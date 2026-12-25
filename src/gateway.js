// The gateway: an OpenAI- and Anthropic-compatible proxy that scrubs every request before it leaves and restores
// the answer on the way back, streamed or not.
//
// It keeps no key. Chat APIs resend the whole conversation each turn, so each request is scrubbed in order with a
// fresh session: the same history gives the same placeholders, and a new turn only adds new ones. The key lives
// for one request, in memory.
//
// config: { listen: '127.0.0.1:8787', upstreams: { openai: 'https://api.openai.com', anthropic: 'https://api.anthropic.com' },
//           policy: 'flag' | 'block' | 'review', terms, categories, strict: false, detectors: [...], audit: '/path/audit.jsonl' | null,
//           decisions: '/path/decisions.json', holdMinutes: 30, allowAttachments: false, maxBody: 32 MB,
//           restoreToolCalls: false, scrubWorkers: min(4, cpus), scrubQueue: 64, scrubTimeoutMs: 60000 }
// and for the review page (gateway-admin.js): admin, adminToken, adminAuth, proxySecret. A field or a policy it does not
// know stops the start: a misspelled "policy" or "upstreams" would send what the firm meant to hold, or send it elsewhere.
//
// An answer's text gets the real values back. Its tool calls keep the placeholders, since a tool can send what it is
// given anywhere, and the model that chose the call read text nobody checked. With restoreToolCalls they are restored
// too, links left out as in text; a streamed call then arrives in one piece.
//
// Under 'review', a request with a value found on thin evidence is held: the client gets 422 with a review id, a
// reviewer decides each value on the admin page (hide it, or leave it as written), and the decision joins the firm's
// word list, so the resent request, and every later one with that value, goes through, until a reviewer takes it back. Held requests and their
// values live in memory only, for holdMinutes; decisions are written to the decisions file (as sensitive as the word
// list it extends).
import { createServer } from 'node:http';
import { Worker } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { scrub, restore, weakIds, parseTermList } from './node.js';
import { readsAsText } from './engine.js';
import { fold } from './fold.js';
import { isNamePart, isOrdinaryWord } from './names.js';
import { TYPES, wrongKind } from './guard.js';

// Fields sent as written, because the API reads them exactly: ids, enums, numbers and switches. A tool's `name` stays
// too. Such a string must look like one (ROLES, SHAPE) and hold nothing the rules find, or the request is refused; an
// object under one of these keys is walked like any other. Everything else is scrubbed, so a field this does not
// know fails safe.
const PASS = new Set(['model', 'role', 'type', 'id', 'tool_use_id', 'tool_call_id', 'stream', 'stream_options', 'max_tokens',
  'max_completion_tokens', 'max_output_tokens', 'temperature', 'top_p', 'top_k', 'n', 'seed', 'presence_penalty', 'frequency_penalty',
  'logprobs', 'top_logprobs', 'logit_bias', 'parallel_tool_calls', 'disable_parallel_tool_use', 'strict', 'reasoning_effort',
  'service_tier', 'store', 'modalities', 'cache_control', 'signature', 'media_type', 'budget_tokens', 'index', 'document_index',
  'start_char_index', 'end_char_index', 'start_page_number', 'end_page_number', 'start_block_index', 'end_block_index']);
// a number in a field sent as written: only these settings, each an integer (true) or not within its range; and the rules
// must find nothing in it. Any other number there is refused: an id or a name is never a number
const NUMBERS = { max_tokens: [0, 2 ** 21, true], max_completion_tokens: [0, 2 ** 21, true], max_output_tokens: [0, 2 ** 21, true],
  budget_tokens: [0, 2 ** 21, true], temperature: [0, 2], top_p: [0, 1], top_k: [0, 100_000, true], n: [1, 128, true],
  seed: [-(2 ** 31), 2 ** 31 - 1, true], presence_penalty: [-2, 2], frequency_penalty: [-2, 2], logprobs: [0, 20, true],
  top_logprobs: [0, 20, true], index: [0, 100_000, true], document_index: [0, 100_000, true], start_block_index: [0, 100_000, true],
  end_block_index: [0, 100_000, true], start_page_number: [0, 100_000, true], end_page_number: [0, 100_000, true],
  start_char_index: [0, 32 * 1024 * 1024, true], end_char_index: [0, 32 * 1024 * 1024, true] };
const ROLES = new Set(['system', 'developer', 'user', 'assistant', 'tool', 'function']);
const SHAPE = /^[\w.:/+=-]+$/; // ids, enums, model and tool names: no spaces, no "@"
// an id or a name never carries a number: nine digits in a row, or a phone- or SSN-shaped group, is a value even glued to
// letters ("call_4471920385", which the rules do not see) or inside a token the rules call a secret. A model's date has
// eight digits. ponytail: a random id with nine digits in a row is refused too: rare in base62 (OpenAI, Anthropic), but
// about 1 in 7 for a 32-hex id (vLLM). If that bites, swap such ids for keyed hashes, the same in tool_call_id
const NUMBER_IN_ID = /\d{9,}|\d{3}[-._/:+]\d{2}[-._/:+]\d{4}|\d{3}[-._/:+]\d{3}[-._/:+]\d{4}/;
// plain text inside ciphertext, read leniently: a run this long is not chance in random bytes (none in 2000 8 KB samples)
// ponytail: a value cut into shorter runs by junk bytes is not seen; only checking provenance would catch it
const TEXT_RUN_8 = /[\t\n\r\x20-\x7E\u00A0-\u052F\u2010-\u205F]{16,}/g, TEXT_RUN_16 = /[\t\n\r\x20-\x7E\u00A0-\u052F\u2010-\u205F]{6,}/g;
// the parent's flags, minus --input-type, which a worker refuses (node --input-type=module -e starts the gateway in tests)
const workerArgv = () => (process.execArgv.some((a) => a.startsWith('--input-type')) ? [] : undefined); // undefined: inherit
const OPAQUE = /^[A-Za-z0-9+/=_-]{32,}$/; // base64 or an id, one unbroken token
const API_WORD = /^[a-z_]+$/; // a key or enum ("text", "tool_result"): left out of the split check, where "lines." + "text" reads as a host
// free-form data (tool inputs and arguments, JSON schemas, metadata): every key and value in it is scrubbed, none passes
const DATA = new Set(['input', 'arguments', 'parameters', 'input_schema', 'schema', 'metadata']);
const SCHEMA_TYPE = new Set(['string', 'number', 'integer', 'boolean', 'object', 'array', 'null']); // a JSON schema's own words
const TEXT_PARTS = new Set(['text', 'input_text', 'tool_result', 'tool_use', 'refusal']);
const ATTACHMENTS = new Set(['image', 'image_url', 'input_image', 'input_audio', 'input_file', 'file', 'document']);
// the only paths sent on: anything else under /v1/messages (batches) or /v1/chat/completions carries text elsewhere
const ROUTES = { '/v1/chat/completions': 'openai', '/v1/messages': 'anthropic', '/v1/messages/count_tokens': 'anthropic' };
const MAX_BODY = 32 * 1024 * 1024; // Anthropic's own request limit
const BIG_BODY = 256 * 1024; // a body that holds a scrub worker for a second or more
const MAX_HELD = 1000;
const MAX_HELD_VALUES = 200; // values in one held request: more than a reviewer can decide is refused
const MAX_HELD_TOTAL = 10_000; // values held across all requests
// held requests per client (a hash of its API key, or its address without one), so one client cannot fill the queue.
// ponytail: keys are not checked until the provider sees them, so a client inventing keys still meets only the global
// caps (MAX_HELD, MAX_HELD_TOTAL); checking keys at the gateway would close that
const MAX_HELD_CLIENT = 50;
const MAX_HELD_CLIENT_VALUES = MAX_HELD_TOTAL / 10; // and a client's share of the held values: 50 requests of 200 would be all of them
// the only query parameters sent on: Anthropic's SDKs mark beta calls with ?beta=true; Azure OpenAI needs api-version
const QUERY = { beta: /^true$/, 'api-version': /^\d{4}-\d{2}-\d{2}(?:-preview)?$/ };
// headers sent on as written, each in the form of what it carries; anything else in them is refused
const HEADERS = { 'anthropic-version': /^\d{4}-\d{2}-\d{2}$/, 'anthropic-beta': /^[a-z0-9.-]+(?:\s*,\s*[a-z0-9.-]+)*$/,
  'openai-organization': /^[\w-]{1,128}$/, 'openai-project': /^[\w-]{1,128}$/ };
const PLACEHOLDER_TAIL = /\\?\[(?:[A-Za-z_]|\\_?)*[ -]?\d*\\?$|\\$|\b[A-Za-z](?:[A-Za-z_]|\\_?){0,15}[ -]?\d*$/; // could still become a placeholder
const SPLIT_WINDOW = 300; // ponytail: a split value reaching further than this either side of the join is not seen
const SPLIT_BACK = 4; // strings before one that it is joined with, while the strings between them are short
// what a line break inside one string can cut: a number or an address, which a hard wrap breaks at a connector or a digit
const WRAPPED = new Set(['EMAIL', 'PHONE', 'SSN', 'CARD', 'IBAN', 'ROUTING', 'ACCOUNT', 'TAX_ID', 'PASSPORT', 'LICENSE']);
const GLUE = /[-@._/+]/;
// a line's own markup, not part of a value: a quote's ">" (nested too), a list's "-", "*", "+", "1." or "1)", a table's
// "|". A marker is followed by a space or the line's end, so the "-" of "-0142" stays
const MARKER = /^\s*(?:(?:>+|[-*+\u2022|]|\d{1,9}[.)])(?=\s|$)\s*)+/;
// the line without its markup on either side; the table's closing "|" is taken off by hand, a regular expression
// ending in $ would be quadratic on a long run
const unmark = (line) => {
  const p = line.replace(MARKER, '');
  let e = p.length;
  while (e && (p[e - 1] === '|' || /\s/.test(p[e - 1]))) e--;
  return p.slice(0, e).trimStart();
};
const RAW_TAIL = 2000; // streamed text kept unrestored, so restore can tell a placeholder inside a link
const RAW_CAP = 16 * 1024; // a link still open after this much: the rest of the answer is not restored
// the audit keeps a model name only when every part of it is a known word or a short version; otherwise its hash
const MODEL_WORDS = new Set(['gpt', 'chatgpt', 'claude', 'gemini', 'sonnet', 'opus', 'haiku', 'instant', 'mini', 'nano', 'turbo', 'preview',
  'latest', 'pro', 'flash', 'lite', 'chat', 'audio', 'realtime', 'search', 'instruct', 'codex', 'thinking', 'exp', 'mistral', 'large',
  'small', 'medium', 'llama', 'deepseek', 'reasoner', 'qwen', 'grok', 'gemma', 'mixtral', 'phi', 'kimi', 'coder', 'oss',
  'anthropic', 'openai', 'google', 'meta', 'mistralai', 'cohere', 'microsoft', 'nvidia', 'amazon', 'moonshotai', 'xai']);
const TOOL_WORDS = new Set(['todo', 'grep', 'glob', 'str', 'sql', 'mcp', 'jira', 'regex', 'screenshot']); // in no word list, and nobody's name
const auditModel = (m) => m == null ? undefined : typeof m === 'string' && m.length <= 64 && m.split(/[-.:/]/).every((w) => MODEL_WORDS.has(w) || /^[a-z]{0,2}\d[\da-z]{0,7}$/.test(w))
  ? m : `sha256:${createHash('sha256').update(JSON.stringify(m)).digest('hex').slice(0, 12)}`;

// the scrubbed text around spans[i], rebuilt from t and the spans, and where its placeholder starts in it. Never found by
// searching the output for "[PERSON_1]": the client can write that itself, and the reviewer would read the client's text
const around = (t, spans, i) => {
  const a = Math.max(0, spans[i].start - 90), b = spans[i].end + 90;
  let j = i; while (j > 0 && spans[j - 1].end > a) j--;
  let context = '', cur = a, at = 0;
  for (; j < spans.length && spans[j].start < b; j++) {
    context += t.slice(cur, Math.max(cur, spans[j].start));
    if (j === i) at = context.length;
    context += `[${spans[j].id}]`; cur = spans[j].end;
  }
  return { context: context + t.slice(cur, Math.max(cur, b)), at };
};

// a span that is a value. Not a secret token, which every id looks like, unless the rules read a value out of it: base64
// of an email is a secret token by its shape, and takes that type when the two spans merge
const isValue = (s) => s.type !== 'SECRET' || s.sources.includes('encoded');
// does the rules' scrub find a value in t? strong: only a value backed by more than thin evidence, since a random id
// has CamelCase runs
const holdsValue = (t, opts, strong) => { const r = scrub(t, { ...opts, spansOnly: true }); const thin = strong ? weakIds(r) : []; return r.spans.some((s) => isValue(s) && !thin.includes(s.id)); };

/** Scrub every text in a request, in order, with one session. Returns the new body and that request's key. */
export async function scrubRequest(api, body, opts, find = null) {
  // the APIs take an object: anything else has no fields to walk, and a string's entries are its characters, one each
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('the request body is not a JSON object, so the request was not sent');
  // a tool's or a model's name made of known words ("read_file", "WebFetch", "gpt-4o-2024-11-20") is no handle and no company.
  // One word alone may be somebody's ("Grant"), and so may words that are all names; the user's own words are never plain
  const plainName = (n) => {
    const w = typeof n === 'string' ? n.split(/[\W_\d]+|(?<=[a-z])(?=[A-Z])/).filter(Boolean).map((x) => x.toLowerCase()) : [];
    return w.length > 1 && !w.every((x) => isNamePart(x)) && w.every((x) => x.length < 3 || isOrdinaryWord(x) || MODEL_WORDS.has(x) || TOOL_WORDS.has(x))
      && !scrub(n, { ...opts, keep: [], spansOnly: true }).spans.some((s) => /term/.test(s.sources));
  };
  opts = { ...opts, keep: [...(opts.keep ?? []), ...(Array.isArray(body.tools) ? body.tools : []).map((t) => t?.function?.name ?? t?.name).filter(plainName)] };
  // last: the last scrub whose session goes on; its key is read once, at the end (reading it costs the whole session)
  let session, last, gate = 0;
  const near = new Map(); // each thin value's first mention, for the reviewer: { context, at }
  const seq = []; // every string sent but numbers ("10" + "Dr. ..." is an address), in order, [text, is it one of the texts]
  const weak = new Set(), counts = {};
  const asWritten = new Set(); // thin ids in fields sent as written: held or refused like any thin value, sent under flag
  // quick: an object key or a number, scrubbed by the rules only (no model) and not one of the texts
  const one = async (t, quick = false, number = false) => {
    if (typeof t !== 'string' || !t.trim()) return t;
    const found = find && !quick ? await find(t) : [];
    if (found.failed?.length) throw new Error(`a model detector failed: ${found.failed.join('; ')}`);
    const r = scrub(t, { ...opts, session, found });
    session = r.session; last = r; gate += r.gate.length;
    if (!number && !(quick && API_WORD.test(r.text))) seq.push([r.text, !quick]);
    const fresh = new Set(weakIds(r).filter((id) => !weak.has(id)));
    for (const id of fresh) weak.add(id);
    r.spans.forEach((sp, i) => { if (fresh.delete(sp.id)) near.set(sp.id, around(t, r.spans, i)); });
    for (const [k, n] of Object.entries(r.counts)) counts[k] = (counts[k] ?? 0) + n;
    return r.text;
  };
  // every key and value inside x, in order; a number is scrubbed as text and goes back as text only if it changed
  const walk = async (x, data = false, k) => {
    if (typeof x === 'string') return k === 'arguments' ? args(x) : one(x);
    if (typeof x === 'number') { const t = await one(String(x), true, true); return t === String(x) ? x : t; }
    if (Array.isArray(x)) { const o = []; for (const v of x) o.push(await walk(v, data)); return o; }
    return x && typeof x === 'object' ? fields(x, {}, data) : x;
  };
  const fields = async (x, own = {}, data = false) => {
    const o = [];
    for (const [k, v] of Object.entries(x)) {
      if (Object.hasOwn(own, k)) o.push([k, await own[k](v)]);
      else if (!data && (PASS.has(k) || k === 'name')) o.push([k, await exact(k, v)]);
      else if (k === 'type' && SCHEMA_TYPE.has(v)) o.push([k, v]); // "Defaults to true." + "boolean" reads as a host
      else o.push([await one(k, true), await walk(v, data || DATA.has(k), data ? undefined : k)]);
    }
    return Object.fromEntries(o);
  };
  const holds = (t, strong) => holdsValue(t, { ...opts, session }, strong);
  // a field the API reads as written: sent as is only if it has the expected shape and holds no value. A value found
  // there on thin evidence joins the request's thin values, so the policy decides it like any other
  const exact = async (k, v) => {
    if (typeof v === 'number') {
      const [min, max, int] = Object.hasOwn(NUMBERS, k) ? NUMBERS[k] : [];
      if (min === undefined || !(v >= min && v <= max) || (int && !Number.isInteger(v))) throw new Error(`a "${k}" field is not in the form the API expects, so the request was not sent`);
      if (holds(String(v), false)) throw new Error(`a "${k}" field holds a value, so the request was not sent`);
      return v;
    }
    if (typeof v !== 'string') return v && typeof v === 'object' ? walk(v) : v;
    if (k === 'role' ? !ROLES.has(v) : !SHAPE.test(v)) throw new Error(`a "${k}" field is not in the form the API expects, so the request was not sent`);
    if (k === 'signature') cipher('signature', v);
    else {
      if (NUMBER_IN_ID.test(v)) throw new Error(`a "${k}" field holds a number, so the request was not sent`);
      // looked at first without keeping anything: a scrub that keeps what it finds is only for a value that stays
      let r = scrub(v, { ...opts, session, spansOnly: true });
      const value = (sp) => isValue(sp) && !(k === 'model' && plainName(v) && /^(?:ORG|HANDLE|PERSON|ID)$/.test(sp.type) && !/term|encoded/.test(sp.sources.join())); // "anthropic/claude-sonnet-4.5", "gpt-4o-2024-11-20"
      if (r.spans.some(value)) r = scrub(v, { ...opts, session });
      const thin = weakIds(r), found = r.spans.filter(value);
      if (found.some((s) => !thin.includes(s.id))) throw new Error(`a "${k}" field holds a value, so the request was not sent`);
      if (found.length) {
        session = r.session; last = r;
        for (const s of found) {
          weak.add(s.id); asWritten.add(s.id); counts[s.type] = (counts[s.type] ?? 0) + 1;
          // the reviewer sees where it was
          const context = `a "${k}" field, sent as written: [${s.id}]`;
          if (!near.has(s.id)) near.set(s.id, { context, at: context.length - s.id.length - 2 });
        }
      }
    }
    // ciphertext and long opaque ids (a thinking signature) stay out of the split check: glued to a word they read as a
    // handle or token, and they were refused as split values. Their content is checked by cipher() instead.
    if (k !== 'model' && !API_WORD.test(v) && !OPAQUE.test(v)) seq.push([v, false]); // "gpt-4o" + "Dr. ..." reads as an address
    return v;
  };
  // ciphertext from the provider (redacted thinking, a thinking signature). A client can put anything there: it must
  // be base64, and base64 that decodes to text is text, refused if it holds a value. Read as UTF-8 and as UTF-16 both
  // ways: UTF-16 of plain text is valid UTF-8 too, with a NUL between letters. Real ciphertext holds no value in any.
  // ponytail: a client's own transform (xor, gzip) before base64 is not undone; only checking provenance would catch it
  const cipher = (what, v) => {
    if (typeof v !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(v)) throw new Error(`a ${what} is not base64, so the request was not sent`);
    // hex and base32 are base64 characters too, and read as base64 they are not text: the rules read every encoding
    if (scrub(v, { ...opts, session, spansOnly: true }).spans.some((s) => s.sources.includes('encoded'))) throw new Error(`a ${what} decodes to text that holds a value, so the request was not sent`);
    const bytes = Buffer.from(v, 'base64');
    for (const enc of ['utf-8', 'utf-16le', 'utf-16be']) {
      let t; try { t = new TextDecoder(enc, { fatal: true }).decode(bytes); } catch { continue; }
      if (holds(t, false)) throw new Error(`a ${what} decodes to text that holds a value, so the request was not sent`);
    }
    // one byte that is not UTF-8 (in front, behind) fails every strict reading: read leniently too, UTF-16 from both
    // byte offsets, and check each long run of plain text in it
    for (const [enc, run] of [['utf-8', TEXT_RUN_8], ['utf-16le', TEXT_RUN_16], ['utf-16be', TEXT_RUN_16]]) for (const o of enc === 'utf-8' ? [0] : [0, 1])
      for (const t of new TextDecoder(enc).decode(bytes.subarray(o)).match(run) ?? [])
        if ((enc !== 'utf-8' || readsAsText(t)) && holds(t, false)) throw new Error(`a ${what} decodes to text that holds a value, so the request was not sent`);
  };
  const args = async (s) => { let j; try { j = JSON.parse(s); } catch { return one(s); } return JSON.stringify(await walk(j, true)); };
  // Every part that carries text is scrubbed, every key of it; a part that cannot be (an image, a PDF) stops the
  // request unless the firm allows attachments. A type this does not know also stops it: new API fields fail closed.
  const part = async (p) => {
    if (!p || typeof p !== 'object' || Array.isArray(p)) return walk(p);
    if (p.type === 'thinking' || p.type === 'redacted_thinking') {
      // Anthropic signs thinking and rejects a changed block, so one the scrub would change is refused. The model wrote
      // it from placeholders, so a real value in it came from the client. Redacted thinking's data is ciphertext.
      if (p.type === 'redacted_thinking') cipher('redacted_thinking block', p.data);
      const plain = p.type === 'redacted_thinking' ? { ...p, data: '' } : p;
      if (JSON.stringify(await walk(plain)) !== JSON.stringify(plain)) throw new Error(`a ${p.type} block holds a value the scrub would change; it is signed, so it cannot be scrubbed (leave it out of the history)`);
      return p;
    }
    if (TEXT_PARTS.has(p.type) || (p.type === 'document' && p.source?.type === 'text')) return fields(p, p.type === 'tool_result' ? { content } : {});
    if (ATTACHMENTS.has(p.type) && opts.allowAttachments) return beside(p);
    throw new Error(ATTACHMENTS.has(p.type) ? `a ${p.type} cannot be scrubbed (set allowAttachments to send them as they are)` : `unknown content type ${p.type}`);
  };
  // the file itself goes as it is; what is written beside it (a title, a context, a file name) is text
  const keep = (v) => v;
  const beside = (x) => (x && typeof x === 'object' && !Array.isArray(x)
    ? fields(x, { data: keep, file_data: keep, url: keep, file_id: keep, source: beside, file: beside, image_url: beside, input_audio: beside, content }) : walk(x));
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
  const key = last ? last.key : { version: 1, map: {} };
  return { body: out, key, weak: [...weak], asWritten: [...asWritten], counts, gate, near, split: splits(seq, { ...opts, session }, key) };
}

/**
 * Everything a request costs in CPU, run in a scrub worker: parse the body, scrub it, run the last check. Returns what
 * the handler needs, the outgoing body already as JSON; { notJson } (not JSON, or not an object) or { error } when it
 * cannot be sent.
 */
export async function scrubBody(api, bytes, opts, find = null) {
  let body;
  try { body = JSON.parse(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')); } catch { return { notJson: true }; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { notJson: true };
  const model = body?.model;
  let s, leak;
  try { s = await scrubRequest(api, body, opts, find); leak = leaks(s.body, s.key); } catch (e) { return { model, error: e.message }; }
  // the reviewer sees each thin value with the scrubbed text around its first mention; at: where its placeholder is
  const items = s.weak.map((w) => ({ id: w, type: w.replace(/_\d+$/, ''), value: s.key.map[w], ...(s.near.get(w) ?? { context: '', at: -1 }) }));
  return { model, out: JSON.stringify(s.body), key: s.key, weak: s.weak, asWritten: s.asWritten, counts: s.counts, gate: s.gate, split: s.split, items, leak };
}

/**
 * Scrub workers, so the main thread only reads and writes sockets and one large request cannot stall the others.
 * Model detectors stay in the main thread's pool (src/detect/pool.js, each model loaded once): a worker asks for them
 * by message. A job waits in a bounded queue; past its time (waiting included) its worker is ended and replaced. Both
 * answer { busy }. Workers start on demand and are unref'd, so an idle gateway's process can still end.
 * One client (its address) scrubs large bodies on all workers but one at most (on the only one, if there is one) and
 * holds a quarter of the queue at most, so a burst of large requests from it cannot starve everyone else; past that it
 * hears { limited }. Small bodies take any free worker. ponytail: behind a proxy every client is one address and
 * shares that; many addresses at once meet only the pool's own bounds
 */
export function scrubPool({ size, queue: maxQueue, timeout, find }) {
  const idle = [], waiting = [];
  let live = 0;
  const big = new Map(), mine = new Map(); // per client: large jobs on a worker, and all its jobs
  const share = Math.max(1, size - 1), most = share + Math.max(1, maxQueue >> 2);
  const count = (m, c, d) => { const n = (m.get(c) ?? 0) + d; if (n) m.set(c, n); else m.delete(c); };
  const dispatch = () => {
    while (idle.length || live < size) {
      const k = waiting.findIndex((j) => !j.big || (big.get(j.client) ?? 0) < share);
      if (k < 0) return;
      const [job] = waiting.splice(k, 1);
      let w = idle.pop();
      if (!w) {
        const x = w = new Worker(new URL('./gateway-worker.js', import.meta.url), { execArgv: workerArgv() });
        live++; x.unref();
        // an error ends the worker; its job (if any) hears of it below, and a new worker takes the next one
        x.on('error', () => {}).on('exit', () => { live--; if (idle.includes(x)) idle.splice(idle.indexOf(x), 1); dispatch(); });
      }
      if (job.big) count(big, job.client, 1);
      start(job, w);
    }
  };
  const start = (job, w) => {
    const msg = async (m) => {
      if (m.result) return job.finish(m.result);
      const found = await Promise.resolve(find(m.text)).catch((e) => Object.assign([], { failed: [String(e?.message ?? e)] }));
      if (!job.done) w.postMessage({ n: m.find, found: [...found], failed: found.failed ?? [] });
    };
    const err = (e) => job.finish({ error: `the scrub worker failed: ${e.message}` }, true);
    job.w = w;
    job.finish = (r, dead) => {
      job.done = true; clearTimeout(job.timer); w.off('message', msg); w.off('error', err);
      if (job.big) count(big, job.client, -1);
      count(mine, job.client, -1);
      if (!dead) idle.push(w);
      job.resolve(r); dispatch();
    };
    w.on('message', msg); w.on('error', err);
    w.postMessage({ api: job.api, bytes: job.bytes, opts: job.opts, find: !!find });
  };
  return {
    scrub: (api, bytes, opts, client = '') => new Promise((resolve) => {
      if ((mine.get(client) ?? 0) >= most) return resolve({ limited: `${most} of this client's requests are being scrubbed already` });
      if (!idle.length && live >= size && waiting.length >= maxQueue) return resolve({ busy: 'too many requests are waiting to be scrubbed' });
      const job = { api, bytes, opts, client, big: bytes.length > BIG_BODY, resolve };
      count(mine, client, 1);
      job.timer = setTimeout(() => {
        const busy = { busy: `the scrub took longer than ${timeout} ms` };
        if (!job.w) { waiting.splice(waiting.indexOf(job), 1); count(mine, client, -1); return resolve(busy); }
        job.w.terminate(); job.finish(busy, true);
      }, timeout);
      waiting.push(job); dispatch();
    }),
    close: () => { for (const w of idle.splice(0)) w.terminate(); },
  };
}

/**
 * A value split across two strings ("maria@" + "egret-energy.example") is found in neither alone: scrub each pair of
 * neighbouring strings joined, with and without a space, as written and with the whitespace, commas, pipes and
 * semicolons at the join taken out, and return the types found across the join. The strings are the texts plus
 * every key and field sent as written (not numbers or API words); one of those sits between two texts without
 * cutting them apart, so each string also meets the last text before it, and the strings before it while what sits
 * between them is short ("maria@" + "ok" + "egret-energy.example"). A line break inside one string is a join too. The
 * texts are already scrubbed: a value wholly on one side is a placeholder by now, so it is not found again.
 */
// a number at the end of one string and an ordinary word at the start of the other ("in 2024" + "Thanks"), or the other
// way round, are two words: glued, they read as an id ("2024Thanks"), and that is not a value cut in two
const twoWords = (x, y) => {
  const l = /[\p{L}\p{N}]+$/u.exec(x)?.[0] ?? '', r = /^[\p{L}\p{N}]+/u.exec(y)?.[0] ?? '';
  const word = (w) => /^\p{L}+$/u.test(w) && isOrdinaryWord(w.toLowerCase());
  return (/^\d+$/.test(l) && word(r)) || (word(l) && /^\d+$/.test(r));
};
// what gluing two whole strings makes by itself: a CamelCase firm ("Hello" + "Hello!"), a user name, and, with an id or a
// field's name on one side (token), a secret token or a firm
const byChance = (s, sep, token) => s.type === 'HANDLE' || (!sep && s.sources.includes('camel')) || (token && /^(?:SECRET|ORG)$/.test(s.type));
function splits(seq, opts, key) {
  const out = new Set();
  const seam = (a, b, token) => {
    const A = a.replace(/[\s,|;]+$/, ''), B = b.replace(/^[\s,|;]+/, '');
    for (const [x, y] of A === a && B === b ? [[a, b]] : [[a, b], [A, B]]) for (const sep of twoWords(x, y) ? [' '] : ['', ' '])
      for (const s of scrub(x + sep + y, { ...opts, spansOnly: true }).spans) if (s.start < x.length && s.end > x.length + sep.length && (/term/.test(s.sources) || !byChance(s, sep, token))) out.add(s.type);
  };
  // a value broken by a line break ("maria@egret-\nenergy.example", "123-45-\n6789"): the lines are joined where a break
  // sits at a connector or between two digits, and the string scrubbed once more. Each line's quote, list or table
  // markup is taken off first: "> 337-555-\n> 0142" is the same number. ponytail: a value wrapped between two
  // letters is not seen; joining at every break refuses numbered lists ("License\n2. Copy") and tables
  const wrapped = (t) => {
    let joined = '';
    const breaks = [];
    for (const line of t.split('\n')) {
      const p = unmark(line), c = joined.at(-1) ?? '', d = p[0] ?? '';
      if (joined && (GLUE.test(c) || GLUE.test(d) || (/\d/.test(c) && /\d/.test(d)))) breaks.push(joined.length);
      else if (joined) joined += '\n';
      joined += p;
    }
    if (!breaks.length) return;
    let k = 0;
    for (const s of scrub(joined, { ...opts, spansOnly: true }).spans) {
      while (k < breaks.length && breaks[k] <= s.start) k++;
      if (WRAPPED.has(s.type) && k < breaks.length && breaks[k] < s.end) out.add(s.type);
    }
  };
  let text = -1;
  for (let i = 0; i < seq.length; i++) {
    const b = seq[i][0].slice(0, SPLIT_WINDOW);
    let j = i - 1;
    for (let between = 0; j >= 0 && i - j <= SPLIT_BACK && between < SPLIT_WINDOW; between += seq[j--][0].length)
      seam(seq[j][0].slice(-SPLIT_WINDOW), b, !seq[j][1] || !seq[i][1]);
    if (text >= 0 && text <= j) seam(seq[text][0].slice(-SPLIT_WINDOW), b, !seq[i][1]);
    if (seq[i][0].includes('\n')) wrapped(seq[i][0]);
    if (seq[i][1]) text = i;
  }
  halves(seq, key, out);
  return [...out];
}

// The halves of a value the scrub found elsewhere in the request, at the end of one string and the start of any later
// one, however much sits between them ("mthibodeaux@", a paragraph, "egret-energy.example"). Read in letters and digits,
// as leaks() reads. Each string's last and first EDGE of them are looked up in the values' cut points, so the work is
// linear in the strings. ponytail: a value cut more than EDGE from both ends is matched on the EDGE either side of the
// cut, which can only refuse more
const EDGE = 32;
const alnum = (t) => fold(t).folded.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
function halves(seq, key, out) {
  const ends = new Map(); // the EDGE before each cut point → the EDGE after it, with the value's type
  for (const [id, raw] of Object.entries(key.map)) {
    const a = alnum(raw), type = id.replace(/_\d+$/, '');
    if (a.length < 6) continue; // as leaks(): a shorter value is in too many words
    for (let k = 1; k < a.length; k++) {
      const e = a.slice(Math.max(0, k - EDGE), k);
      if (!ends.has(e)) ends.set(e, []);
      ends.get(e).push([a.slice(k, k + EDGE), type]);
    }
  }
  // the second halves whose first half ends an earlier string. Each first half is taken once, so a common ending ("1")
  // does not cost every value again
  const armed = new Map();
  for (const [t] of seq) {
    if (!ends.size && !armed.size) return;
    const head = alnum(t.slice(0, SPLIT_WINDOW)).slice(0, EDGE), tail = alnum(t.slice(-SPLIT_WINDOW)).slice(-EDGE);
    for (let l = 1; l <= head.length && armed.size; l++) { const type = armed.get(head.slice(0, l)); if (type) out.add(type); }
    for (let l = 1; l <= tail.length && ends.size; l++) {
      const e = tail.slice(-l);
      for (const [b, type] of ends.get(e) ?? []) if (!armed.has(b)) armed.set(b, type);
      ends.delete(e);
    }
  }
}

/** Is any real value still in what goes out? The last check before a request leaves; true means refuse. */
export function leaks(body, key) {
  // compared folded, as the scrub reads: an invisible character, a look-alike letter or an escape is the same value.
  // Other whitespace is too: any run of it (escaped \n, \t, \r in the JSON too) is one space on both sides
  const s = fold(JSON.stringify(body)).folded.replace(/(?:\s|\\[nrtf])+/g, ' ');
  const low = s.toLowerCase(), bare = s.replace(/ /g, '').toLowerCase();
  // and letters and digits only: "maria,thibodeaux" and "4471;920;385" are the value with other separators
  const alnum = low.replace(/[^\p{L}\p{N}]+/gu, '');
  return Object.values(key.map).some((raw) => {
    const v = fold(raw).folded;
    const spaced = JSON.stringify(v.replace(/\s+/g, ' ')).slice(1, -1).toLowerCase(), none = JSON.stringify(v.replace(/\s+/g, '')).slice(1, -1).toLowerCase();
    // whole words only: "Ann" must not trip on "annual", "Li" not on "link"; a longer value also with no spaces at all,
    // and with nothing but its letters and digits. Plain search, not a regular expression built from the value: a value
    // of any length is fine
    const an = v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    return (spaced.length >= 2 && word(low, spaced)) || (none.length >= 6 && bare.includes(none)) || (an.length >= 6 && alnum.includes(an));
  });
}

// needle in hay with no letter or digit on either side
const word = (hay, needle) => {
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + 1))
    if (!/[\p{L}\p{N}]$/u.test(hay.slice(Math.max(0, i - 2), i)) && !/^[\p{L}\p{N}]/u.test(hay.slice(i + needle.length, i + needle.length + 2))) return true;
  return false;
};

// Is the end of this raw text inside a link address? Asked of restore itself: a probe placeholder there stays one.
// The quotes and ")" close an attribute or a link that holds spaces, so it is seen as a link.
const open = (raw) => restore('[Z_1]"\')', { map: { Z_1: '' } }, { before: raw }) !== '"\')';

/**
 * Restore text as it streams, holding back a tail that might be the start of a placeholder. ctx is the raw text
 * already sent: a link opened earlier, however long ago, is kept whole until it closes, so a placeholder inside it
 * stays one. Blocks of one answer share it, since a client joins them.
 */
export function streamRestorer(key, ctx = { raw: '' }) {
  let held = '';
  const out = (t) => {
    if (ctx.lost) return t; // a link longer than RAW_CAP never closed: nothing more is restored
    const r = /[A-Za-z]\\?[ _-]\d/.test(t) ? restore(t, key, { before: ctx.raw }) : t;
    let raw = ctx.raw + t;
    // asked every 512 characters past the tail, not every piece: keeping more raw text only ever keeps more links
    if (raw.length >= (ctx.next ?? RAW_TAIL + 512)) {
      if (!open(raw)) raw = raw.slice(-RAW_TAIL);
      else if (raw.length > RAW_CAP) { raw = ''; ctx.lost = true; }
      ctx.next = raw.length + 512;
    }
    ctx.raw = raw;
    return r;
  };
  return {
    push(t) {
      const all = held + t;
      const m = PLACEHOLDER_TAIL.exec(all);
      // a placeholder may start an address with no scheme ("[ID_1].host.example/x"): its word is kept back until it ends
      const w = Math.max(...[' ', '\n', '\t'].map((c) => all.lastIndexOf(c))) + 1;
      const cut = all.length - w <= 300 && all.includes('[', w) ? w : m && all.length - m.index <= 24 ? m.index : all.length;
      held = all.slice(cut);
      return out(all.slice(0, cut));
    },
    flush() { const t = out(held); held = ''; return t; },
  };
}

// every string in a tool call's input, keys too, each restored as text is: a placeholder inside a link stays one
const ADDRESS = /^[\x00-\x20]*(?:(?:https?|wss?|ftp|file):|[\\/]{2})/i;
const restoreAll = (x, key) => typeof x === 'string' ? (ADDRESS.test(x) ? x : restore(x, key)) : Array.isArray(x) ? x.map((v) => restoreAll(v, key))
  : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [restore(k, key), restoreAll(v, key)])) : x;
// arguments as JSON text; text that is not JSON (cut off by the token limit) stays as it came
const restoreArgs = (s, key) => { try { return JSON.stringify(restoreAll(JSON.parse(s), key)); } catch { return s; } };

// an answer that is JSON stays JSON: a line break or a quote in a value is written as JSON writes it
const keyFor = (text, key) => {
  try { if (!/^\s*[{[]/.test(text) || typeof JSON.parse(text) !== 'object') return key; } catch { return key; }
  return { ...key, map: Object.fromEntries(Object.entries(key.map).map(([id, v]) => [id, JSON.stringify(v).slice(1, -1)])) };
};

function restoreResponse(api, json, key, tools) {
  if (api === 'openai') for (const c of json.choices ?? []) {
    if (typeof c.message?.content === 'string') c.message.content = restore(c.message.content, keyFor(c.message.content, key));
    if (tools) for (const f of [...(c.message?.tool_calls ?? []).map((t) => t.function), c.message?.function_call]) if (typeof f?.arguments === 'string') f.arguments = restoreArgs(f.arguments, key);
  } else {
    if (tools) for (const b of json.content ?? []) if (b.type === 'tool_use') b.input = restoreAll(b.input, key);
    // a client joins the text blocks, so each is restored after the ones before it
    let before = '';
    for (const b of json.content ?? []) if (b.type === 'text') { const t = b.text; b.text = restore(t, keyFor(t, key), { before }); before += t; }
  }
  return json;
}

// Server-sent events, restored: text deltas go through a restorer per content index; everything else passes as is.
async function pipeStream(api, upstream, res, key, tools) {
  const restorers = new Map();
  // with `tools`: each tool call's arguments so far. A piece of JSON cannot be restored, so a call is sent whole at its end
  const calls = new Map();
  // Anthropic's blocks come one after another and are read as one text; OpenAI's choices are separate answers
  const shared = { raw: '' };
  // a client joins the blocks by index, so restoring in arrival order is only right while they arrive in order: blocks
  // below `done` have all stopped, and text for a later block stops the restoring. Text for a block that has stopped
  // would land before text already restored, so it is left out
  const stopped = new Set();
  let done = 0;
  const r = (i) => { if (!restorers.has(i)) restorers.set(i, streamRestorer(key, api === 'anthropic' ? shared : undefined)); return restorers.get(i); };
  const dec = new TextDecoder();
  let buf = '';
  const emit = (event) => res.write(event + '\n\n');
  const send = (j) => emit(`${api === 'anthropic' ? `event: ${j.type}\n` : ''}data: ${JSON.stringify(j)}`);
  // a call's arguments, held until it is whole. `at` is "choice index" ("0 f" for the older function_call), or Anthropic's block
  const sendCall = (at, last) => {
    const args = restoreArgs(calls.get(at), key);
    calls.delete(at);
    if (api === 'anthropic') return send({ type: 'content_block_delta', index: at, delta: { type: 'input_json_delta', partial_json: args } });
    const [i, n] = at.split(' ');
    send({ ...last, choices: [{ index: +i, delta: n === 'f' ? { function_call: { arguments: args } } : { tool_calls: [{ index: +n, function: { arguments: args } }] }, finish_reason: null }] });
  };
  let last = { object: 'chat.completion.chunk' }; // the latest chunk without its choices and token count, for the chunks added here
  // what is still held back when the answer ends, or is cut off
  const flushAll = () => {
    for (const [i, x] of restorers) {
      const t = x.flush();
      if (t) send(api === 'anthropic' ? { type: 'content_block_delta', index: i, delta: { type: 'text_delta', text: t } } : { ...last, choices: [{ index: i, delta: { content: t }, finish_reason: null }] });
    }
    restorers.clear();
    for (const at of [...calls.keys()]) sendCall(at, last);
  };
  const handle = (block) => {
    const lines = block.split('\n');
    const di = lines.findIndex((l) => l.startsWith('data:'));
    if (di === -1) return emit(block);
    const data = lines[di].slice(5).trim();
    if (data === '[DONE]') { flushAll(); return emit(block); }
    let j; try { j = JSON.parse(data); } catch { return emit(block); }
    if (api === 'openai') {
      const { choices, usage, ...rest } = j;
      last = rest;
      const ended = [];
      for (const c of choices ?? []) {
        const i = c.index ?? 0;
        if (typeof c.delta?.content === 'string') c.delta.content = r(i).push(c.delta.content);
        if (c.finish_reason && restorers.has(i)) { const t = r(i).flush(); if (t) c.delta = { ...c.delta, content: (c.delta?.content ?? '') + t }; } // a client may stop reading here
        if (!tools) continue;
        const hold = (f, n) => { const at = `${i} ${n}`; calls.set(at, (calls.get(at) ?? '') + f.arguments); f.arguments = ''; };
        for (const t of c.delta?.tool_calls ?? []) if (typeof t.function?.arguments === 'string') {
          if (t.index == null) t.function.arguments = restoreArgs(t.function.arguments, key); // a call no later piece can name came whole
          else hold(t.function, t.index);
        }
        if (typeof c.delta?.function_call?.arguments === 'string') hold(c.delta.function_call, 'f');
        if (c.finish_reason) ended.push(...[...calls.keys()].filter((at) => at.startsWith(`${i} `)));
      }
      if (ended.length) { // the calls' names, then their arguments, then the chunk that says the answer is done
        send({ ...last, choices: choices.map((c) => ({ ...c, finish_reason: null })) });
        for (const at of ended) sendCall(at, last);
        for (const c of choices) c.delta = {};
      }
    } else if (tools && j.type === 'content_block_delta' && j.delta?.type === 'input_json_delta') {
      calls.set(j.index, (calls.get(j.index) ?? '') + j.delta.partial_json); j.delta.partial_json = '';
    } else if (j.type === 'content_block_delta' && j.delta?.type === 'text_delta') {
      if (stopped.has(j.index ?? 0)) j.delta.text = '';
      else { if ((j.index ?? 0) !== done) shared.lost = true; j.delta.text = r(j.index ?? 0).push(j.delta.text); }
    } else if (j.type === 'message_stop') flushAll(); // blocks that never said they stopped
    else if (j.type === 'content_block_stop') {
      if (calls.has(j.index)) sendCall(j.index);
      if (restorers.has(j.index)) {
        const t = restorers.get(j.index).flush(); restorers.delete(j.index);
        if (t) send({ type: 'content_block_delta', index: j.index, delta: { type: 'text_delta', text: t } });
      }
      stopped.add(j.index);
      while (stopped.has(done)) done++;
    }
    lines[di] = `data: ${JSON.stringify(j)}`;
    emit(lines.join('\n'));
  };
  const reader = upstream.body.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true }).replace(/\r/g, ''); // lines may end in CRLF; inside JSON a \r is escaped
    let at;
    while ((at = buf.indexOf('\n\n')) !== -1) { handle(buf.slice(0, at)); buf = buf.slice(at + 2); }
  }
  if (buf.trim()) handle(buf);
  flushAll();
  res.end();
}

const POLICIES = ['flag', 'block', 'review'];
const LIMITS = [['holdMinutes', 0.001, 35_000], ['maxBody', 1, 2 ** 31], ['scrubWorkers', 1, 1024], ['scrubQueue', 0, 1e6], ['scrubTimeoutMs', 1, 2 ** 31 - 1]]; // a timer takes 24 days at most
const FIELDS = ['listen', 'upstreams', 'policy', 'terms', 'categories', 'strict', 'detectors', 'find', 'audit', 'decisions', 'holdMinutes', 'allowAttachments',
  'restoreToolCalls', 'maxBody', 'scrubWorkers', 'scrubQueue', 'scrubTimeoutMs', 'admin', 'adminToken', 'adminAuth', 'proxySecret'];

const KINDS = { ...TYPES, terms: [(v) => typeof v === 'string' || (Array.isArray(v) && v.every((t) => typeof t?.word === 'string')), 'the name of a file, the words as one text, or a list of { word, type }'] };

export function createGateway(config = {}) {
  const odd = [...Object.keys(config).filter((k) => !FIELDS.includes(k)), ...Object.keys(config.upstreams ?? {}).filter((k) => k !== 'openai' && k !== 'anthropic').map((k) => `upstreams.${k}`)];
  if (odd.length) throw new Error(`the config has a field the gateway does not know: ${odd.join(', ')}`);
  const wrong = wrongKind(config, KINDS);
  if (wrong) throw new Error(`the config: ${wrong}`);
  if (config.policy !== undefined && !POLICIES.includes(config.policy)) throw new Error(`the policy is one of ${POLICIES.join(', ')}, not ${JSON.stringify(config.policy)}`);
  for (const [k, least, most] of LIMITS) if (config[k] !== undefined && !(typeof config[k] === 'number' && config[k] >= least && config[k] <= most)) throw new Error(`the config: ${k} is a number from ${least} to ${most}, not ${JSON.stringify(config[k])}`);
  if (config.adminAuth !== undefined && config.adminAuth !== 'proxy') throw new Error(`the config: adminAuth is "proxy" or left out, not ${JSON.stringify(config.adminAuth)}`);
  for (const [k, v] of Object.entries(config.upstreams ?? {})) if (!/^https?:\/\/[^\s/]/.test(v)) throw new Error(`the config: upstreams.${k} is an address such as https://api.example.com`);
  if (config.terms === null || (typeof config.terms === 'string' && !config.terms.trim())) throw new Error('the config: terms is empty, so no word of yours would be hidden; leave it out if that is meant');
  if (config.audit) appendFileSync(config.audit, '', { mode: 0o600 }); // one that cannot be written stops the start, not a request that is out already
  const up = { openai: 'https://api.openai.com', anthropic: 'https://api.anthropic.com', ...config.upstreams };
  const decisions = config.decisions && existsSync(config.decisions) ? JSON.parse(readFileSync(config.decisions, 'utf8')) : { hide: [], keep: [] };
  // a value decided both ways (a file from before decisions replaced each other): the later one stands, hide on a tie
  const hideAt = new Map(decisions.hide.map((d) => [d.value, d.at ?? '']));
  decisions.keep = decisions.keep.filter((d) => !hideAt.has(d.value) || hideAt.get(d.value) < (d.at ?? ''));
  decisions.hide = decisions.hide.filter((d) => !decisions.keep.some((k) => k.value === d.value));
  // decisions join the word list as terms, never as word-list text: a "#" or a newline in a value is part of the value.
  // Any separator counts between its words ("Suite #400"), as the reviewer saw it. ponytail: not a run of more than
  // three ("Suite ####400"); a literal search for such values would catch it
  const opts = () => ({ allowAttachments: !!config.allowAttachments, categories: config.categories, strict: config.strict === true, keep: decisions.keep.map((d) => d.value),
    terms: [...(Array.isArray(config.terms) ? config.terms : parseTermList(config.terms)), ...decisions.hide.map((d) => ({ word: d.value, type: d.type, anySep: true }))] });
  const pool = scrubPool({ size: config.scrubWorkers ?? Math.min(4, availableParallelism()), queue: config.scrubQueue ?? 64,
    timeout: config.scrubTimeoutMs ?? 60_000, find: config.find });
  const held = new Map(); // review id → { at, api, model, items: [{ id, type, value, context }] }
  const policyHash = () => createHash('sha256').update(JSON.stringify({ policy: config.policy, terms: config.terms, categories: config.categories, strict: config.strict === true, decisions })).digest('hex').slice(0, 16);
  const audit = (e) => {
    const line = JSON.stringify({ at: new Date().toISOString(), policy: config.policy ?? 'flag', policyHash: policyHash(), ...e });
    if (config.audit) appendFileSync(config.audit, line + '\n', { mode: 0o600 }); else if (config.audit !== null) process.stderr.write(line + '\n');
  };
  const fail = (res, code, message) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { type: 'agent_obf', message } })); };

  // no request may throw out of the handler: an unhandled rejection would end the process, and the review page with it
  const server = createServer((req, res) => handle(req, res).catch(() => { if (!res.headersSent) fail(res, 500, 'the gateway failed on this request'); else res.destroy(); }));
  const handle = async (req, res) => {
    const t0 = Date.now();
    let url; // normalised: /v1/messages/../files is /v1/files
    try { url = new URL(req.url, 'http://x'); } catch { return fail(res, 400, 'the request target is not a valid address'); }
    const api = Object.hasOwn(ROUTES, url.pathname) ? ROUTES[url.pathname] : null;
    if (req.method !== 'POST' || !api) return fail(res, 404, 'agent-obf gateway: POST /v1/chat/completions (OpenAI) or /v1/messages (Anthropic)');
    // the query and the headers are not scrubbed: only known parameters and ids in their own form go on
    for (const [k, v] of url.searchParams) if (!Object.hasOwn(QUERY, k) || !QUERY[k].test(v)) return fail(res, 400, `the query parameter "${k.slice(0, 40)}" is not one the gateway sends on`);
    const headers = { 'content-type': 'application/json' };
    for (const h of ['authorization', 'x-api-key', ...Object.keys(HEADERS)]) {
      const v = req.headers[h];
      if (!v) continue;
      // a beta's date reads as an account number to the rules: the words before it are what is checked
      const words = h === 'anthropic-beta' ? v.replace(/\d{4}-\d{2}-\d{2}/g, ' ') : v;
      if (HEADERS[h] && (!HEADERS[h].test(v) || holdsValue(words, opts(), true))) return fail(res, 400, `the ${h} header is not in the form the API expects, so the request was not sent`);
      headers[h] = v;
    }
    let bytes;
    try {
      const chunks = []; let n = 0;
      for await (const c of req) { if ((n += c.length) > (config.maxBody ?? MAX_BODY)) return fail(res, 413, 'the request is too large'); chunks.push(c); }
      bytes = Buffer.concat(chunks);
    } catch { return fail(res, 400, 'the request body is not JSON'); }
    const s = await pool.scrub(api, bytes, opts(), req.socket.remoteAddress);
    if (s.limited) { audit({ api, outcome: 'limited' }); return fail(res, 429, `too many requests from this client at once (${s.limited}), so the request was not sent; try again once they are done`); }
    if (s.busy) { audit({ api, outcome: 'busy' }); return fail(res, 503, `the gateway is busy (${s.busy}), so the request was not sent; try again shortly`); }
    if (s.notJson) return fail(res, 400, 'the request body is not a JSON object');
    if (s.error) { audit({ api, outcome: 'error' }); return fail(res, 500, `could not scrub the request, so it was not sent: ${s.error}`); }
    if (s.split.length) {
      audit({ api, model: auditModel(s.model), outcome: 'refused-split', split: s.split });
      return fail(res, 422, `a value (${s.split.join(', ')}) is split across two messages or parts, so it was not sent; send it whole`);
    }
    if (config.policy === 'block' && s.weak.length) {
      audit({ api, model: auditModel(s.model), outcome: 'held', counts: s.counts, weak: s.weak.length });
      return fail(res, 422, `held under the firm's policy: ${s.weak.length} value(s) were found on thin evidence (${s.weak.join(', ')}). Whoever runs the gateway can add each to the firm's word list ("Name = PERSON" hides it, "Name = KEEP" leaves it in); then resend.`);
    }
    if (config.policy === 'review' && s.weak.length) {
      if (s.weak.length > MAX_HELD_VALUES) {
        audit({ api, model: auditModel(s.model), outcome: 'refused-too-many', weak: s.weak.length });
        return fail(res, 422, `too many values were found on thin evidence to review (${s.weak.length}, at most ${MAX_HELD_VALUES}); add them to the word list or send less at once`);
      }
      const total = [...held.values()].reduce((n, h) => n + h.items.length, 0);
      const client = createHash('sha256').update(String(req.headers['x-api-key'] ?? req.headers.authorization ?? req.socket.remoteAddress)).digest('hex');
      const mine = [...held.values()].filter((h) => h.client === client);
      const mineValues = mine.reduce((n, h) => n + h.items.length, 0);
      if (held.size >= MAX_HELD || mine.length >= MAX_HELD_CLIENT || mineValues + s.weak.length > MAX_HELD_CLIENT_VALUES || total + s.weak.length > MAX_HELD_TOTAL) return fail(res, 429, 'too many requests are waiting for review; try again once some are decided');
      const id = randomBytes(6).toString('hex');
      held.set(id, { at: Date.now(), api, model: s.model, items: s.items, client });
      setTimeout(() => held.delete(id), (config.holdMinutes ?? 30) * 60_000).unref();
      audit({ api, model: auditModel(s.model), outcome: 'held-for-review', review: id, counts: s.counts, weak: s.weak.length });
      res.writeHead(422, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { type: 'agent_obf_held', review_id: id, message: `held for review (${id}): ${s.weak.length} value(s) were found on thin evidence. Send it again once a reviewer has cleared it.` } }));
    }
    // A value in a field sent as written (a tool name, an id) cannot be replaced, so under flag too it stops the request
    // rather than go out: flag means "hide it and say so", and there it cannot be hidden.
    if (s.asWritten.length) {
      audit({ api, model: auditModel(s.model), outcome: 'refused-as-written', weak: s.asWritten.length });
      return fail(res, 422, `${s.asWritten.length} value(s) sit in a field that is sent as written (a tool name or an id), where they cannot be replaced; rename it and resend`);
    }
    if (s.leak) { audit({ api, outcome: 'refused-leak' }); return fail(res, 500, 'a known value was still in the scrubbed request, so it was not sent'); }
    let upstream;
    // never followed: a redirect would carry the client's key (x-api-key survives one) and the body to another host
    try { upstream = await fetch(up[api] + url.pathname + url.search, { method: 'POST', headers, body: s.out, redirect: 'manual' }); } catch (e) { audit({ api, outcome: 'upstream-error', error: e.message }); return fail(res, 502, `the model API could not be reached: ${e.message}`); }
    if (upstream.status >= 300 && upstream.status < 400) { audit({ api, outcome: 'upstream-redirect', status: upstream.status }); return fail(res, 502, `the model API answered with a redirect (${upstream.status}), which is not followed`); }
    const type = upstream.headers.get('content-type') ?? '';
    audit({ api, model: auditModel(s.model), outcome: 'sent', status: upstream.status, counts: s.counts, weak: s.weak.length, gate: s.gate, stream: type.includes('event-stream'), ms: Date.now() - t0 });
    if (type.includes('event-stream')) {
      res.writeHead(upstream.status, { 'content-type': type, 'cache-control': 'no-cache' });
      return pipeStream(api, upstream, res, s.key, config.restoreToolCalls === true);
    }
    const text = await upstream.text();
    let out = text;
    try { out = JSON.stringify(restoreResponse(api, JSON.parse(text), s.key, config.restoreToolCalls === true)); } catch {}
    res.writeHead(upstream.status, { 'content-type': type || 'application/json' });
    res.end(out);
  };

  const saveDecisions = () => { if (config.decisions) { writeFileSync(config.decisions, JSON.stringify(decisions, null, 1) + '\n', { mode: 0o600 }); chmodSync(config.decisions, 0o600); } };
  /** A reviewer's decision on a held request: { values: { '<id>': 'hide' | 'keep' } }. Every value must be decided. */
  server.review = (id, values, reviewer) => {
    const h = held.get(id);
    if (!h) throw new Error('no such held request (it may have expired)');
    for (const it of h.items) if (!['hide', 'keep'].includes(values?.[it.id])) throw new Error(`decide every value: ${it.id} has no decision`);
    // the last decision on a value wins: it leaves the other list, and its entry says who decided it and when
    for (const it of h.items) {
      decisions.hide = decisions.hide.filter((d) => d.value !== it.value);
      decisions.keep = decisions.keep.filter((d) => d.value !== it.value);
      decisions[values[it.id] === 'hide' ? 'hide' : 'keep'].push({ value: it.value, type: it.type, by: reviewer, at: new Date().toISOString() });
    }
    saveDecisions();
    held.delete(id);
    const n = Object.values(values);
    audit({ outcome: 'reviewed', review: id, reviewer, hide: n.filter((x) => x === 'hide').length, keep: n.filter((x) => x === 'keep').length });
  };
  /** Every decision that stands, newest first: { value, type, by, at, choice: 'hide' | 'keep' }. */
  server.decided = () => ['hide', 'keep'].flatMap((choice) => decisions[choice].map((d) => ({ ...d, choice }))).sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
  server.decisionsKept = !!config.decisions; // or only until this process ends
  /** Take the decision on a value back: the next request with it is held again. */
  server.undo = (value, reviewer) => {
    const had = server.decided().find((d) => d.value === value);
    if (!had) throw new Error('no such choice (it may have been taken back already)');
    for (const c of ['hide', 'keep']) decisions[c] = decisions[c].filter((d) => d.value !== value);
    saveDecisions();
    audit({ outcome: 'decision-undone', reviewer, was: had.choice });
  };
  server.on('close', pool.close);
  server.held = () => [...held].map(([id, { client, ...h }]) => ({ id, ...h })); // the client's hash stays here
  return server;
}
