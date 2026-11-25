// The gateway: an OpenAI- and Anthropic-compatible proxy that scrubs every request before it leaves and restores
// the answer on the way back, streamed or not.
//
// It keeps no key. Chat APIs resend the whole conversation each turn, so each request is scrubbed in order with a
// fresh session: the same history gives the same placeholders, and a new turn only adds new ones. The key lives
// for one request, in memory.
//
// config: { listen: '127.0.0.1:8787', upstreams: { openai: 'https://api.openai.com', anthropic: 'https://api.anthropic.com' },
//           policy: 'flag' | 'block', terms, categories, detectors: [...], audit: '/path/audit.jsonl' | null }
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { scrub, restore } from './node.js';

const WEAK = new Set(['first-name', 'camel', 'said', 'model']);
const PLACEHOLDER_TAIL = /\[[A-Za-z_]*[ _-]?\d*$|\b[A-Za-z][A-Za-z_]{0,15}[ _-]?\d*$/; // could still become a placeholder

/** Scrub every text in a request, in order, with one session. Returns the new body and that request's key. */
export async function scrubRequest(api, body, opts, find = null) {
  let session, key = { version: 1, map: {} }, gate = 0;
  const weak = new Set(), counts = {};
  const one = async (t) => {
    if (typeof t !== 'string' || !t.trim()) return t;
    const found = find ? await find(t) : [];
    if (found.failed?.length) throw new Error(`a model detector failed: ${found.failed.join('; ')}`);
    const r = scrub(t, { ...opts, session, found });
    session = r.session; key = r.key; gate += r.gate.length;
    for (const s of r.spans) { const own = s.sources.filter((x) => x !== 'alias' && x !== 'session'); if (own.length === 1 && WEAK.has(own[0])) weak.add(s.id); }
    for (const [k, n] of Object.entries(r.counts)) counts[k] = (counts[k] ?? 0) + n;
    return r.text;
  };
  const content = async (c) => {
    if (!Array.isArray(c)) return one(c);
    const out = [];
    for (const p of c) out.push(p && (p.type === 'text' || p.type === 'input_text') ? { ...p, text: await one(p.text) } : p);
    return out;
  };
  const out = structuredClone(body);
  if (api === 'anthropic' && out.system != null) out.system = await content(out.system);
  for (const m of out.messages ?? []) m.content = await content(m.content);
  return { body: out, key, weak: [...weak], counts, gate };
}

/** Is any real value still in what goes out? The last check before a request leaves; true means refuse. */
export function leaks(body, key) {
  const s = JSON.stringify(body);
  const esc = (v) => JSON.stringify(v).slice(1, -1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // whole words only: "Ann" must not trip on "annual"
  return Object.values(key.map).some((v) => v.length >= 3 && new RegExp(`(?<![\\p{L}\\p{N}])${esc(v)}(?![\\p{L}\\p{N}])`, 'iu').test(s));
}

/** Restore text as it streams, holding back a tail that might be the start of a placeholder. */
export function streamRestorer(key) {
  let held = '';
  return {
    push(t) {
      const all = held + t;
      const m = PLACEHOLDER_TAIL.exec(all);
      const cut = m && all.length - m.index <= 24 ? m.index : all.length;
      held = all.slice(cut);
      return restore(all.slice(0, cut), key);
    },
    flush() { const t = restore(held, key); held = ''; return t; },
  };
}

function restoreResponse(api, json, key) {
  if (api === 'openai') for (const c of json.choices ?? []) { if (typeof c.message?.content === 'string') c.message.content = restore(c.message.content, key); }
  else for (const b of json.content ?? []) if (b.type === 'text') b.text = restore(b.text, key);
  return json;
}

// Server-sent events, restored: text deltas go through a restorer per content index; everything else passes as is.
async function pipeStream(api, upstream, res, key) {
  const restorers = new Map();
  const r = (i) => { if (!restorers.has(i)) restorers.set(i, streamRestorer(key)); return restorers.get(i); };
  const dec = new TextDecoder();
  let buf = '';
  const emit = (event) => res.write(event + '\n\n');
  const handle = (block) => {
    const lines = block.split('\n');
    const di = lines.findIndex((l) => l.startsWith('data:'));
    if (di === -1) return emit(block);
    const data = lines[di].slice(5).trim();
    if (data === '[DONE]') {
      // flush what was held back, as one more chunk, before the end
      for (const [i, x] of restorers) { const t = x.flush(); if (t) emit(`data: ${JSON.stringify({ object: 'chat.completion.chunk', choices: [{ index: i, delta: { content: t } }] })}`); }
      restorers.clear();
      return emit(block);
    }
    let j; try { j = JSON.parse(data); } catch { return emit(block); }
    if (api === 'openai') {
      for (const c of j.choices ?? []) if (typeof c.delta?.content === 'string') c.delta.content = r(c.index ?? 0).push(c.delta.content);
    } else if (j.type === 'content_block_delta' && j.delta?.type === 'text_delta') {
      j.delta.text = r(j.index ?? 0).push(j.delta.text);
    } else if (j.type === 'content_block_stop' && restorers.has(j.index)) {
      const t = restorers.get(j.index).flush(); restorers.delete(j.index);
      if (t) emit(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: j.index, delta: { type: 'text_delta', text: t } })}`);
    }
    lines[di] = `data: ${JSON.stringify(j)}`;
    emit(lines.join('\n'));
  };
  const reader = upstream.body.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let at;
    while ((at = buf.indexOf('\n\n')) !== -1) { handle(buf.slice(0, at)); buf = buf.slice(at + 2); }
  }
  if (buf.trim()) handle(buf);
  res.end();
}

export function createGateway(config = {}) {
  const up = { openai: 'https://api.openai.com', anthropic: 'https://api.anthropic.com', ...config.upstreams };
  const policyHash = createHash('sha256').update(JSON.stringify({ policy: config.policy, terms: config.terms, categories: config.categories })).digest('hex').slice(0, 16);
  const audit = (e) => {
    const line = JSON.stringify({ at: new Date().toISOString(), policy: config.policy ?? 'flag', policyHash, ...e });
    if (config.audit) appendFileSync(config.audit, line + '\n', { mode: 0o600 }); else if (config.audit !== null) process.stderr.write(line + '\n');
  };
  const fail = (res, code, message) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { type: 'agent_obf', message } })); };

  return createServer(async (req, res) => {
    const t0 = Date.now();
    const api = req.url.startsWith('/v1/chat/completions') ? 'openai' : req.url.startsWith('/v1/messages') ? 'anthropic' : null;
    if (req.method !== 'POST' || !api) return fail(res, 404, 'agent-obf gateway: POST /v1/chat/completions (OpenAI) or /v1/messages (Anthropic)');
    let body;
    try { const chunks = []; for await (const c of req) chunks.push(c); body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return fail(res, 400, 'the request body is not JSON'); }
    let s;
    try { s = await scrubRequest(api, body, { terms: config.terms, categories: config.categories }, config.find); } catch (e) { audit({ api, outcome: 'error', error: e.message }); return fail(res, 500, `could not scrub the request, so it was not sent: ${e.message}`); }
    if (config.policy === 'block' && s.weak.length) {
      audit({ api, model: body.model, outcome: 'held', counts: s.counts, weak: s.weak.length });
      return fail(res, 422, `held under the firm's policy: ${s.weak.length} value(s) were found on thin evidence (${s.weak.join(', ')}). Add them to the word list or mark them as kept, then resend.`);
    }
    if (leaks(s.body, s.key)) { audit({ api, outcome: 'refused-leak' }); return fail(res, 500, 'a known value was still in the scrubbed request, so it was not sent'); }
    const headers = {};
    for (const h of ['authorization', 'x-api-key', 'anthropic-version', 'anthropic-beta', 'openai-organization', 'openai-project', 'content-type']) if (req.headers[h]) headers[h] = req.headers[h];
    headers['content-type'] ??= 'application/json';
    let upstream;
    try { upstream = await fetch(up[api] + req.url, { method: 'POST', headers, body: JSON.stringify(s.body) }); } catch (e) { audit({ api, outcome: 'upstream-error', error: e.message }); return fail(res, 502, `the model API could not be reached: ${e.message}`); }
    const type = upstream.headers.get('content-type') ?? '';
    audit({ api, model: body.model, outcome: 'sent', status: upstream.status, counts: s.counts, weak: s.weak.length, gate: s.gate, stream: type.includes('event-stream'), ms: Date.now() - t0 });
    if (type.includes('event-stream')) {
      res.writeHead(upstream.status, { 'content-type': type, 'cache-control': 'no-cache' });
      return pipeStream(api, upstream, res, s.key);
    }
    const text = await upstream.text();
    let out = text;
    try { out = JSON.stringify(restoreResponse(api, JSON.parse(text), s.key)); } catch {}
    res.writeHead(upstream.status, { 'content-type': type || 'application/json' });
    res.end(out);
  });
}
