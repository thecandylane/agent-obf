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
import { scrub, restore, weakIds, parseTermList } from './node.js';

// Fields sent as written, because the API reads them exactly: ids, enums, numbers and switches. A tool's `name` stays
// too. Everything else is scrubbed, so a field this does not know fails safe.
const PASS = new Set(['model', 'role', 'type', 'id', 'tool_use_id', 'tool_call_id', 'stream', 'stream_options', 'max_tokens',
  'max_completion_tokens', 'max_output_tokens', 'temperature', 'top_p', 'top_k', 'n', 'seed', 'presence_penalty', 'frequency_penalty',
  'logprobs', 'top_logprobs', 'logit_bias', 'parallel_tool_calls', 'disable_parallel_tool_use', 'strict', 'reasoning_effort',
  'service_tier', 'store', 'modalities', 'cache_control', 'signature', 'media_type', 'budget_tokens', 'index', 'document_index',
  'start_char_index', 'end_char_index', 'start_page_number', 'end_page_number', 'start_block_index', 'end_block_index']);
// free-form data (tool inputs and arguments, JSON schemas, metadata): every key and value in it is scrubbed, none passes
const DATA = new Set(['input', 'arguments', 'parameters', 'input_schema', 'schema', 'metadata']);
const TEXT_PARTS = new Set(['text', 'input_text', 'tool_result', 'tool_use', 'refusal']);
const ATTACHMENTS = new Set(['image', 'image_url', 'input_image', 'input_audio', 'input_file', 'file', 'document']);
// the only paths sent on: anything else under /v1/messages (batches) or /v1/chat/completions carries text elsewhere
const ROUTES = { '/v1/chat/completions': 'openai', '/v1/messages': 'anthropic', '/v1/messages/count_tokens': 'anthropic' };
const MAX_BODY = 32 * 1024 * 1024; // Anthropic's own request limit
const MAX_HELD = 1000;
const PLACEHOLDER_TAIL = /\[[A-Za-z_]*[ _-]?\d*$|\b[A-Za-z][A-Za-z_]{0,15}[ _-]?\d*$/; // could still become a placeholder
const SPLIT_WINDOW = 300; // ponytail: a split value reaching further than this either side of the join is not seen
const RAW_TAIL = 2000; // streamed text kept unrestored, so restore can tell a placeholder inside a link

/** Scrub every text in a request, in order, with one session. Returns the new body and that request's key. */
export async function scrubRequest(api, body, opts, find = null) {
  let session, key = { version: 1, map: {} }, gate = 0;
  const texts = [];
  const weak = new Set(), counts = {};
  // quick: an object key or a number, scrubbed by the rules only (no model) and not one of the texts
  const one = async (t, quick = false) => {
    if (typeof t !== 'string' || !t.trim()) return t;
    const found = find && !quick ? await find(t) : [];
    if (found.failed?.length) throw new Error(`a model detector failed: ${found.failed.join('; ')}`);
    const r = scrub(t, { ...opts, session, found });
    session = r.session; key = r.key; gate += r.gate.length;
    if (!quick) texts.push(r.text);
    for (const id of weakIds(r)) weak.add(id);
    for (const [k, n] of Object.entries(r.counts)) counts[k] = (counts[k] ?? 0) + n;
    return r.text;
  };
  // every key and value inside x, in order; a number is scrubbed as text and goes back as text only if it changed
  const walk = async (x, data = false, k) => {
    if (typeof x === 'string') return k === 'arguments' ? args(x) : one(x);
    if (typeof x === 'number') { const t = await one(String(x), true); return t === String(x) ? x : t; }
    if (Array.isArray(x)) { const o = []; for (const v of x) o.push(await walk(v, data)); return o; }
    return x && typeof x === 'object' ? fields(x, {}, data) : x;
  };
  const fields = async (x, own = {}, data = false) => {
    const o = [];
    for (const [k, v] of Object.entries(x)) {
      if (Object.hasOwn(own, k)) o.push([k, await own[k](v)]);
      else if (!data && (PASS.has(k) || k === 'name')) o.push([k, v]);
      else o.push([await one(k, true), await walk(v, data || DATA.has(k), data ? undefined : k)]);
    }
    return Object.fromEntries(o);
  };
  const args = async (s) => { let j; try { j = JSON.parse(s); } catch { return one(s); } return JSON.stringify(await walk(j, true)); };
  // Every part that carries text is scrubbed, every key of it; a part that cannot be (an image, a PDF) stops the
  // request unless the firm allows attachments. A type this does not know also stops it: new API fields fail closed.
  const part = async (p) => {
    if (!p || typeof p !== 'object' || Array.isArray(p)) return walk(p);
    if (p.type === 'thinking' || p.type === 'redacted_thinking') {
      // Anthropic signs thinking and rejects a changed block, so one the scrub would change is refused. The model wrote
      // it from placeholders, so a real value in it came from the client. Redacted thinking's data is ciphertext.
      const plain = p.type === 'redacted_thinking' ? { ...p, data: '' } : p;
      if (JSON.stringify(await walk(plain)) !== JSON.stringify(plain)) throw new Error(`a ${p.type} block holds a value the scrub would change; it is signed, so it cannot be scrubbed (leave it out of the history)`);
      return p;
    }
    if (TEXT_PARTS.has(p.type) || (p.type === 'document' && p.source?.type === 'text')) return fields(p, p.type === 'tool_result' ? { content } : {});
    if (ATTACHMENTS.has(p.type) && opts.allowAttachments) return p;
    throw new Error(ATTACHMENTS.has(p.type) ? `a ${p.type} cannot be scrubbed (set allowAttachments to send them as they are)` : `unknown content type ${p.type}`);
  };
  const content = async (c) => {
    if (!Array.isArray(c)) return walk(c);
    const out = [];
    for (const p of c) out.push(await part(p));
    return out;
  };
  // a message's `name` is who spoke, not a tool: scrubbed
  const message = (m) => m && typeof m === 'object' && !Array.isArray(m) ? fields(m, { content, name: (v) => walk(v) }) : walk(m);
  const messages = async (ms) => { if (!Array.isArray(ms)) return walk(ms); const o = []; for (const m of ms) o.push(await message(m)); return o; };
  const out = await fields(body, { system: content, messages });
  return { body: out, key, weak: [...weak], counts, gate, texts, split: splits(texts, { ...opts, session }) };
}

/**
 * A value split across two texts ("maria@" + "egret-energy.example") is found in neither alone: scrub each pair of
 * neighbouring texts joined, with and without a space, and return the types found across the join.
 */
function splits(texts, opts) {
  const out = [];
  for (let i = 1; i < texts.length; i++) for (const sep of ['', ' ']) {
    const a = texts[i - 1].slice(-SPLIT_WINDOW);
    for (const s of scrub(a + sep + texts[i].slice(0, SPLIT_WINDOW), opts).spans) if (s.start < a.length && s.end > a.length + sep.length) out.push(s.type);
  }
  return [...new Set(out)];
}

/** Is any real value still in what goes out? The last check before a request leaves; true means refuse. */
export function leaks(body, key) {
  const s = JSON.stringify(body);
  const esc = (v) => JSON.stringify(v).slice(1, -1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // whole words only: "Ann" must not trip on "annual", "Li" not on "link"
  return Object.values(key.map).some((v) => v.length >= 2 && new RegExp(`(?<![\\p{L}\\p{N}])${esc(v)}(?![\\p{L}\\p{N}])`, 'iu').test(s));
}

/** Restore text as it streams, holding back a tail that might be the start of a placeholder. */
export function streamRestorer(key) {
  let held = '', raw = '';
  // restore sees the raw text before each piece, so a placeholder inside a link split across chunks stays a placeholder
  const out = (t) => { const r = restore(t, key, { before: raw }); raw = (raw + t).slice(-RAW_TAIL); return r; };
  return {
    push(t) {
      const all = held + t;
      const m = PLACEHOLDER_TAIL.exec(all);
      const cut = m && all.length - m.index <= 24 ? m.index : all.length;
      held = all.slice(cut);
      return out(all.slice(0, cut));
    },
    flush() { const t = out(held); held = ''; return t; },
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
  // decisions join the word list as terms, never as word-list text: a "#" or a newline in a value is part of the value
  const opts = () => ({ allowAttachments: !!config.allowAttachments, categories: config.categories, keep: decisions.keep.map((d) => d.value),
    terms: [...(Array.isArray(config.terms) ? config.terms : parseTermList(config.terms)), ...decisions.hide.map((d) => ({ word: d.value, type: d.type }))] });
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
    if (s.split.length) {
      audit({ api, model: body.model, outcome: 'refused-split', split: s.split });
      return fail(res, 422, `a value (${s.split.join(', ')}) is split across two messages or parts, so it was not sent; send it whole`);
    }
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
    // never followed: a redirect would carry the client's key (x-api-key survives one) and the body to another host
    try { upstream = await fetch(up[api] + url.pathname + url.search, { method: 'POST', headers, body: JSON.stringify(s.body), redirect: 'manual' }); } catch (e) { audit({ api, outcome: 'upstream-error', error: e.message }); return fail(res, 502, `the model API could not be reached: ${e.message}`); }
    if (upstream.status >= 300 && upstream.status < 400) { audit({ api, outcome: 'upstream-redirect', status: upstream.status }); return fail(res, 502, `the model API answered with a redirect (${upstream.status}), which is not followed`); }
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
