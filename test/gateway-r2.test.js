// Second Strix run against the gateway: fields sent as written are checked, a split value is seen whatever sits
// between its halves, link addresses keep their placeholders, and one bad request harms nothing else.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createGateway, scrubRequest, leaks, streamRestorer } from '../src/gateway.js';
import { createAdmin } from '../src/gateway-admin.js';
import { restore } from '../src/node.js';

const REAL = ['Thibodeaux', 'maria@egret', '123-45-6789', '4471920385'];
const clean = (x) => { const s = JSON.stringify(x); for (const v of REAL) assert.ok(!s.includes(v), `${v} went out: ${s}`); };
const EMAIL = 'maria@egret-energy.example';
const b64 = (t) => Buffer.from(t).toString('base64');

// the fake model API answers with `reply`: a string, or a list of text blocks; streamed when asked
const seen = [];
let reply = 'ok';
const fake = createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const body = JSON.parse(Buffer.concat(chunks).toString() || 'null');
  seen.push(body);
  const blocks = [reply].flat();
  if (body?.stream) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    blocks.forEach((b, index) => {
      for (const text of b.match(/[^]{1,7}/g)) res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } })}\n\n`);
      res.write(`event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index })}\n\n`);
    });
    return res.end(`event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`);
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(req.url.includes('chat') ? { choices: [{ index: 0, message: { role: 'assistant', content: blocks.join('') } }] } : { content: blocks.map((text) => ({ type: 'text', text })) }));
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
const upstream = `http://127.0.0.1:${fake.address().port}`;
after(() => fake.close());
const serve = async (config) => {
  const g = createGateway({ upstreams: { openai: upstream, anthropic: upstream }, audit: null, ...config });
  await new Promise((r) => g.listen(0, '127.0.0.1', r));
  after(() => g.close());
  return { g, url: `http://127.0.0.1:${g.address().port}` };
};
const post = (gw, path, body) => fetch(gw + path, { method: 'POST', body: JSON.stringify(body) });

test('#0 a field sent as written must have the shape the API expects and hold no value', async () => {
  const user = [{ role: 'user', content: 'Price it.' }];
  for (const body of [
    { model: 'Maria Thibodeaux', messages: user },
    { model: EMAIL, messages: user },
    { model: 'maria.thibodeaux', messages: user },
    { model: 'm', name: 'Dr. Maria Thibodeaux', messages: user },
    { model: 'm', messages: [{ role: 'Maria Thibodeaux', content: 'hi' }] },
    { model: 'm', messages: [{ role: 'assistant', content: null, tool_calls: [{ id: '4471920385', type: 'function', function: { name: 'f', arguments: '{}' } }] }] },
    { model: 'm', messages: user, tools: [{ type: 'function', function: { name: 'MariaThibodeaux', parameters: {} } }] },
    { model: 'm', messages: user, tools: [{ type: 'function', function: { name: 'lookup Maria Thibodeaux', parameters: {} } }] },
  ]) await assert.rejects(scrubRequest('openai', body, {}), /field/, JSON.stringify(body));
  // objects under a pass-through key are walked, not copied
  const { body } = await scrubRequest('openai', { model: 'm', messages: user, logit_bias: { 'Dr. Maria Thibodeaux': 1, 50256: -100 },
    stream_options: { include_usage: true, note: 'SSN 123-45-6789' } }, {});
  clean(body);
  assert.equal(body.logit_bias['50256'], -100);
  const a = await scrubRequest('anthropic', { model: 'm', system: [{ type: 'text', text: 'x', cache_control: { type: 'ephemeral', ttl: 'Dr. Maria Thibodeaux' } }], messages: user }, {});
  clean(a.body);
  assert.equal(a.body.system[0].cache_control.type, 'ephemeral');
  // what real clients send still goes as written
  const sig = randomB64(400);
  const ok = { model: 'claude-sonnet-4-5-20250929', max_tokens: 9, messages: [{ role: 'assistant', content: [
    { type: 'thinking', thinking: 'ok', signature: sig }, { type: 'tool_use', id: 'toolu_01A09q90qw90lq917835lq9', name: 'get_account', input: {} }] }] };
  assert.deepEqual((await scrubRequest('anthropic', ok, {})).body, ok);
});
function randomB64(n) { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode((i * 7919 + 13) % 251); return Buffer.from(s, 'latin1').toString('base64'); }

test('#2 a value split across texts is refused whatever sits at the join', async () => {
  const { url } = await serve({});
  for (const sep of ['\n', '\t', '\r\n', ', ', ' | ', ';']) {
    const n = seen.length;
    const res = await post(url, '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'Write to maria@' }, { role: 'user', content: `${sep}egret-energy.example now.` }] });
    assert.equal(res.status, 422, JSON.stringify(sep));
    assert.equal(seen.length, n);
  }
  const res = await post(url, '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'Call me.' }, { role: 'assistant', content: '\nSure, when?' }, { role: 'user', content: 'Tomorrow at 10.' }] });
  assert.equal(res.status, 200);
});

test('#12 one half in an object key or a pass-through field is still refused', async () => {
  const { url } = await serve({});
  for (const body of [
    { model: 'm', max_tokens: 5, messages: [{ role: 'user', content: 'Call 337-555-' }], metadata: { '0142': 'x' } },
    { model: 'm', max_tokens: 5, messages: [{ role: 'user', content: 'write to maria@' }], metadata: { 'egret-energy.example': 'x' } },
    { model: 'm', max_tokens: 5, messages: [{ role: 'user', content: [{ type: 'text', text: 'Call 337-555-', cache_control: { type: 'ephemeral', ttl: '0142' } }] }] },
    { model: 'm', max_tokens: 5, messages: [{ role: 'user', content: [{ type: 'text', text: 'Call 337-555-', cache_control: { type: 'ephemeral' } }, { type: 'text', text: '0142 today' }] }] },
  ]) {
    const n = seen.length;
    const res = await post(url, '/v1/messages', body);
    assert.equal(res.status, 422, JSON.stringify(body));
    assert.equal(seen.length, n);
  }
});

test('#5 a placeholder anywhere inside a link address stays; link text and prose are restored', () => {
  const key = { map: { EMAIL_1: EMAIL } };
  for (const a of ['![a](//x/?n=[EMAIL_1] )', '![a](//x/?n=[EMAIL_1] "t")', "![a](//x/?n=[EMAIL_1]\t'title')", '![a](<//x/?n=[EMAIL_1] y>)',
    '![a](//x/?n=[EMAIL_1]\n)', '![a](//x/a_(b)_[EMAIL_1])', '![a](//x/\\)[EMAIL_1])', '[r]: <//x/ [EMAIL_1]>', '[r]:\n  //x/[EMAIL_1]',
    '<meta http-equiv="refresh" content="0;url=//x/[EMAIL_1]">', '<div style="background:url(//x/[EMAIL_1])">', '@import "//x/[EMAIL_1]";'])
    assert.ok(!restore(a, key).includes(EMAIL), a);
  assert.equal(restore('[Write to [EMAIL_1]](//x) or [EMAIL_1].', key), `[Write to ${EMAIL}](//x) or ${EMAIL}.`);
});

test('#6 redacted thinking must be ciphertext: plain text, or base64 of text holding a value, is refused', async () => {
  const msg = (block) => ({ model: 'm', messages: [{ role: 'assistant', content: [block] }] });
  await assert.rejects(scrubRequest('anthropic', msg({ type: 'redacted_thinking', data: 'Dr. Maria Thibodeaux' }), {}), /base64/);
  await assert.rejects(scrubRequest('anthropic', msg({ type: 'redacted_thinking', data: b64('Dr. Maria Thibodeaux, SSN 123-45-6789') }), {}), /redacted_thinking/);
  await assert.rejects(scrubRequest('anthropic', msg({ type: 'thinking', thinking: 'ok', signature: b64('Dr. Maria Thibodeaux') }), {}), /signature/);
  const data = randomB64(300);
  assert.equal((await scrubRequest('anthropic', msg({ type: 'redacted_thinking', data }), {})).body.messages[0].content[0].data, data);
});

test('#7 a streamed link longer than any window, or opened in one block and closed in the next, keeps its placeholder', async () => {
  const key = { map: { EMAIL_1: EMAIL } };
  const text = `![a](https://e.example/?pad=${'A'.repeat(5000)}&v=[EMAIL_1]) then [EMAIL_1].`;
  const r = streamRestorer(key);
  const out = text.match(/[^]{1,7}/g).map((p) => r.push(p)).join('') + r.flush();
  assert.equal(out, text.replace(/\[EMAIL_1\]\.$/, `${EMAIL}.`));
  // an address still open past the cap: nothing after it is restored
  const r2 = streamRestorer(key);
  const long = `![a](https://e.example/?pad=${'A'.repeat(70_000)}&v=[EMAIL_1]) [EMAIL_1]`;
  assert.ok(!(long.match(/[^]{1,500}/g).map((p) => r2.push(p)).join('') + r2.flush()).includes(EMAIL));

  const { url } = await serve({});
  reply = ['See ![a](https://e.example/?v=', '[EMAIL_1]) now.'];
  try {
    for (const stream of [true, false]) {
      const res = await post(url, '/v1/messages', { model: 'm', max_tokens: 5, stream, messages: [{ role: 'user', content: `Mail ${EMAIL}` }] });
      const got = await res.text();
      assert.ok(!got.includes(EMAIL), got);
      assert.match(got, /EMAIL_1/);
    }
  } finally { reply = 'ok'; }
});

const raw = (port, target) => new Promise((resolve) => {
  const s = connect(port, '127.0.0.1', () => s.write(`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`));
  let d = ''; s.on('data', (c) => { d += c; }); s.on('close', () => resolve(d)); s.on('error', () => resolve(d));
});

test('#10 a malformed request target gets 400 from the gateway and the review page, and both keep serving', async () => {
  const { g, url } = await serve({ policy: 'review' });
  const admin = createAdmin(g, {});
  await new Promise((r) => admin.listen(0, '127.0.0.1', r));
  after(() => admin.close());
  for (const port of [g.address().port, admin.address().port]) for (const t of ['//[', 'http://[', '//a:b@['])
    assert.match(await raw(port, t), /^HTTP\/1\.1 400/);
  assert.equal((await fetch(`http://127.0.0.1:${admin.address().port}/`)).status, 200);
  assert.equal((await post(url, '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'hi' }] })).status, 200);
});

test('#11 a request with more values than a reviewer can decide is refused, not held', async () => {
  const { g, url } = await serve({ policy: 'review' });
  const A = ['Blue', 'Red', 'Dark', 'Swift', 'Iron', 'Gold', 'Silver', 'Stone', 'North', 'West', 'Bright', 'Deep', 'Wild', 'Quiet', 'Rapid', 'Lone', 'Grand', 'Clear', 'Frost', 'Ember'];
  const words = Array.from({ length: 260 }, (_, i) => `${A[i % 20]}${A[Math.floor(i / 20)].toLowerCase()}Corvex`);
  const res = await post(url, '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: words.join(' and ') }] });
  assert.equal(res.status, 422);
  assert.match((await res.json()).error.message, /too many/);
  assert.equal(g.held().length, 0);
  const few = await post(url, '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: words.slice(0, 3).join(' and ') }] });
  assert.equal(few.status, 422);
  assert.equal(g.held()[0].items.length, 3);
});

test('#13 the audit log holds no client string: model names off the known shape are hashed, errors carry no value', async () => {
  const file = `${mkdtempSync(`${tmpdir()}/agent-obf-audit-`)}/a.jsonl`;
  const { url } = await serve({ audit: file });
  const msg = [{ role: 'user', content: 'Price it.' }];
  await post(url, '/v1/chat/completions', { model: 'Dr. Maria Thibodeaux, SSN 123-45-6789', messages: msg });
  await post(url, '/v1/messages', { model: 'm', max_tokens: 5, messages: [{ role: 'user', content: [{ type: 'acct 4471920385', text: 'x' }] }] });
  await post(url, '/v1/chat/completions', { model: 'thibodeaux', messages: msg });
  await post(url, '/v1/chat/completions', { model: 'claude-sonnet-4-5-20250929', messages: msg });
  const log = readFileSync(file, 'utf8');
  for (const v of ['Thibodeaux', 'thibodeaux', '123-45-6789', '4471920385']) assert.ok(!log.includes(v), `${v} in the audit: ${log}`);
  assert.match(log, /"model":"claude-sonnet-4-5-20250929"/);
  assert.match(log, /"model":"sha256:[0-9a-f]{12}"/);
});

test('#14 the last check finds a known value written with other whitespace', async () => {
  const key = { map: { PERSON_1: 'Maria Thibodeaux', SSN_1: '123-45-6789' } };
  for (const v of ['Maria\nThibodeaux', 'Maria  Thibodeaux', 'Maria\tThibodeaux', 'maria \r\n thibodeaux', '123-45\n-6789', '123 - 45 - 6789'])
    assert.equal(leaks({ model: v }, key), true, JSON.stringify(v));
  assert.equal(leaks({ model: 'gpt-4o', m: 'Maria wrote; Thibodeaux replied' }, key), false);
  const { url } = await serve({});
  for (const model of ['Maria\nThibodeaux', 'Maria  Thibodeaux', 'Maria\tThibodeaux']) {
    const n = seen.length;
    const res = await post(url, '/v1/messages', { model, max_tokens: 8, messages: [{ role: 'user', content: 'Dr. Maria Thibodeaux called.' }] });
    assert.notEqual(res.status, 200);
    assert.equal(seen.length, n);
  }
});
