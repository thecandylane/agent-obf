// The gateway: an OpenAI- and Anthropic-compatible proxy that scrubs every request before it leaves and restores
// the answer on the way back, streamed or not.
//
// It keeps no key. Chat APIs resend the whole conversation each turn, so each request is scrubbed in order with a
// fresh session: the same history gives the same placeholders, and a new turn only adds new ones. The key lives
// for one request, in memory.
//
// config: { listen: '127.0.0.1:8787', upstreams: { openai: 'https://api.openai.com', anthropic: 'https://api.anthropic.com' },
//           policy: 'flag' | 'block' | 'review', terms, categories, detectors: [...], audit: '/path/audit.jsonl' | null,
//           decisions: '/path/decisions.json', holdMinutes: 30, allowAttachments: false, maxBody: 32 MB }
//
// Under 'review', a request with a value found on thin evidence is held: the client gets 422 with a review id, a
// reviewer decides each value on the admin page (hide it, or leave it as written), and the decision joins the firm's
// word list, so the resent request, and every later one with that value, goes through. Held requests and their
// values live in memory only, for holdMinutes; decisions are written to the decisions file (as sensitive as the word
// list it extends).
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { scrub, restore, weakIds } from './node.js';

// the model's own output, which only ever saw placeholders (and thinking is signed: changing it is refused)
const MODEL_OWN = new Set(['thinking', 'redacted_thinking', 'refusal']);
const ATTACHMENTS = new Set(['image', 'image_url', 'input_image', 'input_audio', 'input_file', 'file', 'document']);
// the only paths sent on: anything else under /v1/messages (batches) or /v1/chat/completions carries text elsewhere
const ROUTES = { '/v1/chat/completions': 'openai', '/v1/messages': 'anthropic', '/v1/messages/count_tokens': 'anthropic' };
const MAX_BODY = 32 * 1024 * 1024; // Anthropic's own request limit
const MAX_HELD = 1000;
const PLACEHOLDER_TAIL = /\[[A-Za-z_]*[ _-]?\d*$|\b[A-Za-z][A-Za-z_]{0,15}[ _-]?\d*$/; // could still become a placeholder

/** Scrub every text in a request, in order, with one session. Returns the new body and that request's key. */
export async function scrubRequest(api, body, opts, find = null) {
  let session, key = { version: 1, map: {} }, gate = 0;
  const texts = [];
  const weak = new Set(), counts = {};
  const one = async (t) => {
    if (typeof t !== 'string' || !t.trim()) return t;
    const found = find ? await find(t) : [];
    if (found.failed?.length) throw new Error(`a model detector failed: ${found.failed.join('; ')}`);
    const r = scrub(t, { ...opts, session, found });
    session = r.session; key = r.key; gate += r.gate.length; texts.push(r.text);
    for (const id of weakIds(r)) weak.add(id);
    for (const [k, n] of Object.entries(r.counts)) counts[k] = (counts[k] ?? 0) + n;
    return r.text;
  };
  // every string inside a value (tool inputs and arguments), in order
  const deep = async (x) => typeof x === 'string' ? one(x) : Array.isArray(x) ? Promise.all(x.map(deep))
    : x && typeof x === 'object' ? Object.fromEntries(await Promise.all(Object.entries(x).map(async ([k, v]) => [k, await deep(v)]))) : x;
  const args = async (s) => { try { return JSON.stringify(await deep(JSON.parse(s))); } catch { return one(s); } };
  // Every part that carries text is scrubbed; a part that cannot be (an image, a PDF) stops the request unless the
  // firm allows attachments. A type this does not know also stops it: new API fields fail closed.
  const part = async (p) => {
    if (!p || typeof p !== 'object') return p;
    if (p.type === 'text' || p.type === 'input_text') return { ...p, text: await one(p.text) };
    if (p.type === 'tool_result') return { ...p, content: await content(p.content) };
    if (p.type === 'tool_use') return { ...p, input: await deep(p.input) };
    if (p.type === 'document' && p.source?.type === 'text') return { ...p, source: { ...p.source, data: await one(p.source.data) } };
    if (MODEL_OWN.has(p.type)) return p;
    if (ATTACHMENTS.has(p.type) && opts.allowAttachments) return p;
    throw new Error(ATTACHMENTS.has(p.type) ? `a ${p.type} cannot be scrubbed (set allowAttachments to send them as they are)` : `unknown content type ${p.type}`);
  };
  const content = async (c) => {
    if (!Array.isArray(c)) return one(c);
    const out = [];
    for (const p of c) out.push(await part(p));
    return out;
  };
  const out = structuredClone(body);
  if (api === 'anthropic' && out.system != null) out.system = await content(out.system);
  for (const m of out.messages ?? []) {
    m.content = await content(m.content);
    for (const c of m.tool_calls ?? []) if (typeof c.function?.arguments === 'string') c.function.arguments = await args(c.function.arguments);
    if (typeof m.function_call?.arguments === 'string') m.function_call.arguments = await args(m.function_call.arguments);
  }
  return { body: out, key, weak: [...weak], counts, gate, texts };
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
  const decisions = config.decisions && existsSync(config.decisions) ? JSON.parse(readFileSync(config.decisions, 'utf8')) : { hide: [], keep: [] };
  const opts = () => ({ allowAttachments: !!config.allowAttachments, terms: [config.terms ?? '', ...decisions.hide.map((d) => `${d.value} = ${d.type}`)].join('\n'), categories: config.categories, keep: decisions.keep.map((d) => d.value) });
  const held = new Map(); // review id → { at, api, model, items: [{ id, type, value, context }] }
  const policyHash = () => createHash('sha256').update(JSON.stringify({ policy: config.policy, terms: config.terms, categories: config.categories, decisions })).digest('hex').slice(0, 16);
  const audit = (e) => {
    const line = JSON.stringify({ at: new Date().toISOString(), policy: config.policy ?? 'flag', policyHash: policyHash(), ...e });
    if (config.audit) appendFileSync(config.audit, line + '\n', { mode: 0o600 }); else if (config.audit !== null) process.stderr.write(line + '\n');
  };
  const fail = (res, code, message) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { type: 'agent_obf', message } })); };

  const server = createServer(async (req, res) => {
    const t0 = Date.now();
    const url = new URL(req.url, 'http://x'); // normalised: /v1/messages/../files is /v1/files
    const api = Object.hasOwn(ROUTES, url.pathname) ? ROUTES[url.pathname] : null;
    if (req.method !== 'POST' || !api) return fail(res, 404, 'agent-obf gateway: POST /v1/chat/completions (OpenAI) or /v1/messages (Anthropic)');
    let body;
    try {
      const chunks = []; let n = 0;
      for await (const c of req) { if ((n += c.length) > (config.maxBody ?? MAX_BODY)) return fail(res, 413, 'the request is too large'); chunks.push(c); }
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch { return fail(res, 400, 'the request body is not JSON'); }
    let s;
    try { s = await scrubRequest(api, body, opts(), config.find); } catch (e) { audit({ api, outcome: 'error', error: e.message }); return fail(res, 500, `could not scrub the request, so it was not sent: ${e.message}`); }
    if (config.policy === 'block' && s.weak.length) {
      audit({ api, model: body.model, outcome: 'held', counts: s.counts, weak: s.weak.length });
      return fail(res, 422, `held under the firm's policy: ${s.weak.length} value(s) were found on thin evidence (${s.weak.join(', ')}). Add them to the word list or mark them as kept, then resend.`);
    }
    if (config.policy === 'review' && s.weak.length) {
      if (held.size >= MAX_HELD) return fail(res, 429, 'too many requests are waiting for review; try again once some are decided');
      const id = randomBytes(6).toString('hex');
      // the reviewer sees each value with the scrubbed text around its first mention
      const items = s.weak.map((w) => {
        const t = s.texts.find((x) => x.includes(`[${w}]`)) ?? '';
        const at = t.indexOf(`[${w}]`);
        return { id: w, type: w.replace(/_\d+$/, ''), value: s.key.map[w], context: at < 0 ? '' : t.slice(Math.max(0, at - 90), at + w.length + 92) };
      });
      held.set(id, { at: Date.now(), api, model: body.model, items });
      setTimeout(() => held.delete(id), (config.holdMinutes ?? 30) * 60_000).unref();
      audit({ api, model: body.model, outcome: 'held-for-review', review: id, counts: s.counts, weak: s.weak.length });
      res.writeHead(422, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { type: 'agent_obf_held', review_id: id, message: `held for review (${id}): ${s.weak.length} value(s) were found on thin evidence. Send it again once a reviewer has cleared it.` } }));
    }
    if (leaks(s.body, s.key)) { audit({ api, outcome: 'refused-leak' }); return fail(res, 500, 'a known value was still in the scrubbed request, so it was not sent'); }
    const headers = {};
    for (const h of ['authorization', 'x-api-key', 'anthropic-version', 'anthropic-beta', 'openai-organization', 'openai-project', 'content-type']) if (req.headers[h]) headers[h] = req.headers[h];
    headers['content-type'] ??= 'application/json';
    let upstream;
    try { upstream = await fetch(up[api] + url.pathname + url.search, { method: 'POST', headers, body: JSON.stringify(s.body) }); } catch (e) { audit({ api, outcome: 'upstream-error', error: e.message }); return fail(res, 502, `the model API could not be reached: ${e.message}`); }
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

  /** A reviewer's decision on a held request: { values: { '<id>': 'hide' | 'keep' } }. Every value must be decided. */
  server.review = (id, values, reviewer) => {
    const h = held.get(id);
    if (!h) throw new Error('no such held request (it may have expired)');
    for (const it of h.items) if (!['hide', 'keep'].includes(values?.[it.id])) throw new Error(`decide every value: ${it.id} has no decision`);
    for (const it of h.items) {
      const list = values[it.id] === 'hide' ? decisions.hide : decisions.keep;
      if (!list.some((d) => d.value === it.value)) list.push({ value: it.value, type: it.type, by: reviewer, at: new Date().toISOString() });
    }
    if (config.decisions) { writeFileSync(config.decisions, JSON.stringify(decisions, null, 1) + '\n', { mode: 0o600 }); chmodSync(config.decisions, 0o600); }
    held.delete(id);
    const n = Object.values(values);
    audit({ outcome: 'reviewed', review: id, reviewer, hide: n.filter((x) => x === 'hide').length, keep: n.filter((x) => x === 'keep').length });
  };
  server.held = () => [...held].map(([id, h]) => ({ id, ...h }));
  return server;
}
