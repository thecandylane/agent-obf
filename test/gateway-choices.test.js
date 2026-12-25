// What a firm can see and undo at the gateway: past decisions, a config that says something it does not do, and the
// real values in an answer's tool calls.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGateway } from '../src/gateway.js';
import { createAdmin } from '../src/gateway-admin.js';

const t = mkdtempSync(join(tmpdir(), 'agent-obf-choices-'));
const ARGS = { to: '[PERSON_1]', rows: [{ '[ORG_1]': 'Person 1' }], url: 'https://a.example/?q=[PERSON_1]', n: 2 };
const cut = (s) => s.match(/.{1,9}/g);
const seen = [];
const fake = createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const body = JSON.parse(Buffer.concat(chunks)), chat = req.url.includes('chat'), args = JSON.stringify(ARGS);
  seen.push(JSON.stringify(body));
  res.writeHead(200, { 'content-type': body.stream ? 'text/event-stream' : 'application/json' });
  const ev = (o) => res.write(`${o.type ? `event: ${o.type}\n` : ''}data: ${JSON.stringify(o)}\n\n`);
  if (!body.stream) return res.end(JSON.stringify(chat ? { choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'f', arguments: args } }] } }] }
    : { content: [{ type: 'text', text: 'To [PERSON_1].' }, { type: 'tool_use', id: 't1', name: 'f', input: ARGS }] }));
  if (chat) {
    for (const i of [0, 1]) ev({ choices: [{ index: 0, delta: { tool_calls: [{ index: i, id: `c${i}`, function: { name: 'f', arguments: '' } }] } }] });
    for (const p of cut(args)) for (const i of [0, 1]) ev({ choices: [{ index: 0, delta: { tool_calls: [{ index: i, function: { arguments: p } }] } }] });
    ev({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
    return res.end('data: [DONE]\n\n');
  }
  ev({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't1', name: 'f', input: {} } });
  for (const p of cut(args)) ev({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: p } });
  ev({ type: 'content_block_stop', index: 0 }); ev({ type: 'message_stop' }); res.end();
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
after(() => fake.close());
const upstream = `http://127.0.0.1:${fake.address().port}`;
const listen = async (s) => { await new Promise((r) => s.listen(0, '127.0.0.1', r)); after(() => s.close()); return `http://127.0.0.1:${s.address().port}`; };
const serve = async (config) => { const g = createGateway({ upstreams: { openai: upstream, anthropic: upstream }, audit: null, ...config }); return { g, url: await listen(g) }; };
const ask = (url, text, extra = {}, path = '/v1/chat/completions') => fetch(url + path, { method: 'POST', body: JSON.stringify({ model: 'x', messages: [{ role: 'user', content: text }], ...extra }) });

test('a past decision is listed and can be taken back: the value is held again', async () => {
  const file = join(t, 'decisions.json');
  const { g, url } = await serve({ policy: 'review', decisions: file });
  const ad = await listen(createAdmin(g, {}));
  const h = { 'x-agent-obf': 'review', 'content-type': 'application/json' };
  const api = async (path, body) => { const r = await fetch(ad + path, body ? { method: 'POST', headers: h, body: JSON.stringify(body) } : { headers: h }); return [r.status, await r.json()]; };
  assert.equal((await ask(url, 'Ask Maria about it.')).status, 422);
  const [{ id, items }] = g.held();
  assert.equal((await api(`/api/held/${id}`, { values: { [items[0].id]: 'keep' } }))[0], 200);
  assert.equal((await ask(url, 'Ask Maria about it.')).status, 200);
  assert.match(seen.at(-1), /Maria/);
  const [, { decided, kept }] = await api('/api/decided');
  assert.equal(kept, true);
  assert.deepEqual(decided.map((d) => [d.value, d.choice, d.by]), [['Maria', 'keep', 'local']]);
  assert.equal((await fetch(`${ad}/api/undo`, { method: 'POST', body: '{"value":"Maria"}' })).status, 403, 'the header a cross-site form cannot send');
  assert.equal((await api('/api/undo', { value: 'Maria' }))[0], 200);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { hide: [], keep: [] });
  assert.equal((await ask(url, 'Ask Maria about it.')).status, 422, 'held again');
  assert.equal((await api('/api/undo', { value: 'Maria' }))[0], 400);
});

test('a policy or a field the gateway does not know stops the start, and so does a word list that is not there', () => {
  assert.throws(() => createGateway({ policy: 'reveiw' }), /one of flag, block, review, not "reveiw"/);
  assert.throws(() => createGateway({ polcy: 'block' }), /does not know: polcy/);
  assert.throws(() => createGateway({ upstreams: { openAI: upstream } }), /upstreams\.openAI/);
  // a switch written as a word is always true: "strict": "false" would turn it on, "restoreToolCalls": "false" too
  for (const wrong of [{ strict: 'false' }, { restoreToolCalls: 'false' }, { categories: { emails: 'false' } }, { detectors: 'gliner-pii' }, { terms: 7 }]) assert.throws(() => createGateway(wrong), new RegExp(Object.keys(wrong)[0]));
  const bin = fileURLToPath(new URL('../bin/agent-obf-gateway.js', import.meta.url)), cfg = join(t, 'g.json');
  for (const [text, why] of [['{"terms": "firm.csv"}', /word list firm\.csv/], ['{"upstream": {}}', /does not know: upstream/], ['{oops', /could not read .*g\.json/]]) {
    writeFileSync(cfg, text);
    const r = spawnSync('node', [bin, cfg], { encoding: 'utf8', timeout: 10_000 });
    assert.equal(r.status, 1); assert.match(r.stderr, why); assert.doesNotMatch(r.stderr, /\n\s+at /);
  }
});

test('block: the word list settles a held value either way, as the message says', async () => {
  const { url } = await serve({ policy: 'block' });
  const r = await ask(url, 'Ask Maria about it.');
  assert.equal(r.status, 422); assert.match((await r.json()).error.message, /"Name = KEEP" leaves it in/);
  for (const [terms, sent] of [['Maria = KEEP', /Ask Maria about/], ['Maria = PERSON', /Ask \[PERSON_1\] about/]]) {
    assert.equal((await ask((await serve({ policy: 'block', terms })).url, 'Ask Maria about it.')).status, 200); assert.match(seen.at(-1), sent);
  }
});

const MEMO = 'Dr. Maria Thibodeaux works at Egret Energy LLC.';
const REAL = { to: 'Maria Thibodeaux', rows: [{ 'Egret Energy LLC': 'Maria Thibodeaux' }], url: ARGS.url, n: 2 };
const events = async (r) => (await r.text()).split('\n').filter((l) => l.startsWith('data: {')).map((l) => JSON.parse(l.slice(6)));
test('tool calls in an answer keep the placeholders, unless the firm turns restoring on', async () => {
  for (const [config, want] of [[{}, ARGS], [{ restoreToolCalls: true }, REAL]]) {
    const { url } = await serve(config);
    const o = await (await ask(url, MEMO)).json();
    assert.deepEqual(JSON.parse(o.choices[0].message.tool_calls[0].function.arguments), want);
    const a = await (await ask(url, MEMO, {}, '/v1/messages')).json();
    assert.equal(a.content[0].text, 'To Maria Thibodeaux.'); assert.deepEqual(a.content[1].input, want);
    // streamed: two OpenAI calls at once, each put together by its index, all before the finish; one Anthropic block
    const os = await events(await ask(url, MEMO, { stream: true })), got = ['', ''];
    const end = os.findIndex((e) => e.choices[0].finish_reason);
    os.forEach((e, i) => { for (const c of e.choices[0].delta.tool_calls ?? []) { if (c.function.arguments) assert.ok(i < end); got[c.index] += c.function.arguments; } });
    assert.deepEqual(got.map((s) => JSON.parse(s)), [want, want]);
    const as = await events(await ask(url, MEMO, { stream: true }, '/v1/messages'));
    const at = as.findIndex((e) => e.type === 'content_block_stop');
    assert.deepEqual(JSON.parse(as.slice(0, at).map((e) => e.delta?.partial_json ?? '').join('')), want);
  }
});

test('streamed tool calls in every shape an upstream sends: whole in one chunk, unnumbered, the older function_call, cut off', async () => {
  let sse = '';
  const raw = createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(sse); }); });
  const at = await listen(raw);
  const { url } = await serve({ upstreams: { openai: at, anthropic: at }, restoreToolCalls: true });
  const said = async (evs, path, done = '') => { sse = evs.map((e) => `${e.type ? `event: ${e.type}\n` : ''}data: ${JSON.stringify(e)}\n\n`).join('') + done; return events(await ask(url, MEMO, { stream: true }, path)); };
  const args = '{"to":"[PERSON_1]"}', whole = '{"to":"Maria Thibodeaux"}', DONE = 'data: [DONE]\n\n';
  const call = (o, f) => ({ tool_calls: [{ ...o, function: f }] });
  const argsOf = (es) => es.flatMap((e) => e.choices.flatMap((c) => c.delta.tool_calls ?? [])).map((c) => c.function.arguments ?? '').join('');

  // the name, the arguments and the finish in one chunk: the name is sent first, the finish last, the count once
  let es = await said([{ id: 'x', usage: { total_tokens: 9 }, choices: [{ index: 0, delta: { content: 'Hi [PERSON_1].', ...call({ index: 0, id: 'c' }, { name: 'mail', arguments: args }) }, finish_reason: 'tool_calls' }] }], undefined, DONE);
  assert.equal(argsOf(es), whole);
  assert.equal(es[0].choices[0].delta.tool_calls[0].function.name, 'mail');
  assert.deepEqual(es.map((e) => e.choices[0].finish_reason).filter(Boolean), ['tool_calls']);
  assert.ok(es.findIndex((e) => argsOf([e])) < es.findIndex((e) => e.choices[0].finish_reason));
  assert.equal(es.filter((e) => e.usage).length, 1);
  assert.equal(es.map((e) => e.choices[0].delta.content ?? '').join(''), 'Hi Maria Thibodeaux.');

  // two calls without a number stay two
  es = await said([{ choices: [{ index: 0, delta: { tool_calls: ['a', 'b'].map((id) => ({ id, function: { name: id, arguments: args } })) } }] }, { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }], undefined, DONE);
  assert.deepEqual(es[0].choices[0].delta.tool_calls.map((c) => c.function.arguments), [whole, whole]);

  es = await said([{ choices: [{ index: 0, delta: { function_call: { name: 'mail', arguments: args.slice(0, 9) } } }] }, { choices: [{ index: 0, delta: { function_call: { arguments: args.slice(9) } } }] }, { choices: [{ index: 0, delta: {}, finish_reason: 'function_call' }] }], undefined, DONE);
  assert.equal(es.map((e) => e.choices[0].delta.function_call?.arguments ?? '').join(''), whole);

  // no finish, no [DONE]: what was held back still comes
  es = await said([{ choices: [{ index: 0, delta: { content: 'For [PERSON_1', ...call({ index: 0 }, { name: 'mail', arguments: args }) } }] }]);
  assert.equal(argsOf(es), whole); assert.equal(es.map((e) => e.choices[0].delta.content ?? '').join(''), 'For Maria Thibodeaux');
  es = await said([{ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: args } }], '/v1/messages');
  assert.equal(es.map((e) => e.delta?.partial_json ?? '').join(''), whole);
});
