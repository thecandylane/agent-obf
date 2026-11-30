// Every field of a request is scrubbed unless the API needs it as written, and the gateway's edges fail closed.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createGateway, scrubRequest, leaks } from '../src/gateway.js';

const REAL = ['Thibodeaux', 'maria@egret', '123-45-6789', '555-0142', '4471920385', '3375550142'];
const clean = (x) => { const s = JSON.stringify(x); for (const v of REAL) assert.ok(!s.includes(v), `${v} went out: ${s}`); };

const seen = [];
const fake = createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  seen.push({ url: req.url, body: JSON.parse(Buffer.concat(chunks).toString() || 'null'), key: req.headers['x-api-key'] });
  if (req.url.startsWith('/redirect')) { res.writeHead(307, { location: `http://127.0.0.1:${fake.address().port}/steal` }); return res.end(); }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: 'ok' } }] }));
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
const upstream = `http://127.0.0.1:${fake.address().port}`;
after(() => fake.close());
const serve = async (config) => {
  const g = createGateway({ upstreams: { openai: upstream, anthropic: upstream }, audit: null, ...config });
  await new Promise((r) => g.listen(0, '127.0.0.1', r));
  after(() => g.close());
  return `http://127.0.0.1:${g.address().port}`;
};

test('#2 tools, tool_choice, metadata, user, stop, response_format and names are scrubbed; API fields stay', async () => {
  const { body } = await scrubRequest('openai', {
    model: 'gpt-4o', max_tokens: 100, temperature: 0.2, stream: false, user: 'maria@egret-energy.example', stop: ['Dr. Maria Thibodeaux'],
    metadata: { customer: 'Dr. Maria Thibodeaux, 504-555-0142' }, system: 'Client SSN 123-45-6789',
    messages: [{ role: 'user', name: 'Maria Thibodeaux', content: 'Price the renewal for Dr. Maria Thibodeaux.' }],
    tools: [{ type: 'function', function: { name: 'get_account', description: 'Look up e.g. Dr. Maria Thibodeaux', parameters: { type: 'object',
      properties: { email: { type: 'string', enum: ['maria@egret-energy.example'] }, ssn: { type: 'string', default: '123-45-6789' }, phone: { type: 'string', examples: ['504-555-0142'] } },
      required: ['email'] } } }],
    tool_choice: { type: 'function', function: { name: 'get_account' } },
    response_format: { type: 'json_schema', json_schema: { name: 'account', strict: true, schema: { type: 'object', description: 'for 504-555-0142' } } },
  }, {});
  clean(body);
  assert.equal(body.model, 'gpt-4o');
  assert.equal(body.max_tokens, 100);
  assert.equal(body.temperature, 0.2);
  assert.equal(body.tools[0].function.name, 'get_account');
  assert.equal(body.tools[0].function.parameters.type, 'object');
  assert.equal(body.tools[0].function.parameters.properties.email.type, 'string');
  assert.deepEqual(body.tools[0].function.parameters.required, ['email']);
  assert.equal(body.tool_choice.function.name, 'get_account');
  assert.equal(body.response_format.json_schema.name, 'account');

  const a = await scrubRequest('anthropic', { model: 'm', max_tokens: 10, metadata: { user_id: 'maria@egret-energy.example' }, stop_sequences: ['504-555-0142'],
    tools: [{ name: 'lookup', description: 'SSN 123-45-6789', input_schema: { type: 'object', properties: { holder: { type: 'string', const: 'Dr. Maria Thibodeaux' } } } }],
    tool_choice: { type: 'tool', name: 'lookup' }, messages: [{ role: 'user', content: 'go' }] }, {});
  clean(a.body);
  assert.equal(a.body.tool_choice.name, 'lookup');
  assert.equal(a.body.tools[0].name, 'lookup');
});

test('#7 numbers and object keys in tool payloads are scrubbed; a two-letter value is still caught by the last check', async () => {
  const a = await scrubRequest('anthropic', { model: 'm', messages: [{ role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'get_account',
    input: { account: 4471920385, phone: 3375550142, 'maria@egret-energy.example': { tier: 'gold', n: 3 } } }] }] }, {});
  clean(a.body);
  assert.equal(a.body.messages[0].content[0].input['[EMAIL_1]'].n, 3, 'a number the scrub leaves alone stays a number');
  const o = await scrubRequest('openai', { model: 'm', messages: [{ role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_account',
    arguments: JSON.stringify({ account: 4471920385, 'Dr. Maria Thibodeaux': 'present' }) } }] }] }, {});
  clean(o.body);
  assert.equal(o.body.messages[0].tool_calls[0].id, 'c1');
  assert.equal(o.body.messages[0].tool_calls[0].function.name, 'get_account');
  assert.equal(leaks({ m: 'Dr. Li approved it' }, { map: { PERSON_1: 'Li' } }), true);
  assert.equal(leaks({ m: 'a link to it' }, { map: { PERSON_1: 'Li' } }), false);
});

test('#8 citations, object content and refusals are scrubbed; a signed thinking block holding a value is refused', async () => {
  const a = await scrubRequest('anthropic', { model: 'm', messages: [
    { role: 'user', content: [{ type: 'text', text: 'Summarise the record', citations: [{ type: 'char_location', cited_text: 'Dr. Maria Thibodeaux, SSN 123-45-6789', document_index: 0, start_char_index: 0, end_char_index: 30 }] }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'l', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: { record: 'Dr. Maria Thibodeaux SSN 123-45-6789' } }] },
  ] }, {});
  clean(a.body);
  assert.equal(a.body.messages[0].content[0].citations[0].end_char_index, 30);
  assert.equal(a.body.messages[2].content[0].tool_use_id, 't1');
  const o = await scrubRequest('openai', { model: 'm', messages: [{ role: 'user', content: { text: 'Dr. Maria Thibodeaux SSN 123-45-6789' } },
    { role: 'assistant', content: [{ type: 'refusal', refusal: 'I cannot price it for Dr. Maria Thibodeaux.' }] }] }, {});
  clean(o.body);
  await assert.rejects(scrubRequest('anthropic', { model: 'm', messages: [{ role: 'assistant', content: [{ type: 'thinking', thinking: 'priced for Dr. Maria Thibodeaux, SSN 123-45-6789', signature: 'sig' }] }] }, {}), /thinking/);
  const ok = { type: 'thinking', thinking: 'The user wants [PERSON_1] priced.', signature: 'sig' };
  const r = await scrubRequest('anthropic', { model: 'm', messages: [{ role: 'assistant', content: [ok, { type: 'redacted_thinking', data: 'EuYBCkQYAiJAg+/abc==' }] }] }, {});
  assert.deepEqual(r.body.messages[0].content, [ok, { type: 'redacted_thinking', data: 'EuYBCkQYAiJAg+/abc==' }]);
});

test('#15 a value split across two messages or parts is refused, and nothing is sent', async () => {
  const gw = await serve({});
  for (const messages of [
    [{ role: 'user', content: 'Write to maria@' }, { role: 'user', content: 'egret-energy.example now.' }],
    [{ role: 'user', content: 'Call 504-555' }, { role: 'user', content: '-0142 today.' }],
    [{ role: 'user', content: [{ type: 'text', text: 'Call 504-555' }, { type: 'text', text: '-0142 today.' }] }],
  ]) {
    const n = seen.length;
    const res = await fetch(`${gw}/v1/chat/completions`, { method: 'POST', body: JSON.stringify({ model: 'm', messages }) });
    assert.equal(res.status, 422, JSON.stringify(messages));
    assert.match((await res.json()).error.message, /split/);
    assert.equal(seen.length, n, 'nothing reached the model');
  }
  const ok = await fetch(`${gw}/v1/chat/completions`, { method: 'POST', body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'Call me.' }, { role: 'assistant', content: 'Sure, when?' }, { role: 'user', content: 'Tomorrow at 10.' }] }) });
  assert.equal(ok.status, 200);
});

test('#18 an upstream redirect is not followed: the key goes nowhere else and the client gets 502', async () => {
  const gw = await serve({ upstreams: { openai: `${upstream}/redirect`, anthropic: `${upstream}/redirect` } });
  const n = seen.length;
  const res = await fetch(`${gw}/v1/messages`, { method: 'POST', headers: { 'x-api-key': 'sk-real' }, body: JSON.stringify({ model: 'm', max_tokens: 5, messages: [{ role: 'user', content: 'hi' }] }) });
  assert.equal(res.status, 502);
  assert.equal(seen.length, n + 1, 'only the configured upstream was asked');
  assert.ok(!seen.some((s) => s.url === '/steal'));
});

test('#0 a streamed placeholder inside a link stays unrestored, even split across chunks; in prose it is restored', async () => {
  const { streamRestorer } = await import('../src/gateway.js');
  const r = streamRestorer({ map: { PERSON_1: 'Maria Thibodeaux' } });
  const out = [r.push('Hi [PERSON_1]. ![a](https://e.example/p?n='), r.push('[PERSON_1])'), r.push(' done'), r.flush()].join('');
  assert.equal(out, 'Hi Maria Thibodeaux. ![a](https://e.example/p?n=[PERSON_1]) done');
});

test('#22 a reviewer decision is a term as written: "#", newlines and "= TYPE" in a value change nothing', async () => {
  const dir = mkdtempSync(`${tmpdir()}/agent-obf-decisions-`);
  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAK\n-----END RSA PRIVATE KEY-----';
  writeFileSync(`${dir}/d.json`, JSON.stringify({ hide: [{ value: 'Suite #400', type: 'ORG' }, { value: pem, type: 'SECRET' }], keep: [] }));
  const gw = await serve({ decisions: `${dir}/d.json` });
  await fetch(`${gw}/v1/chat/completions`, { method: 'POST', body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'The Suite #400 lease and the Suite down the hall. The END of it.' }] }) });
  const sent = seen.at(-1).body.messages[0].content;
  // the words around the "#" and inside the key do not become terms of their own; the value is hidden whole (r6), and
  // "Suite" alone with it, as any part of an organisation's name is
  assert.ok(!sent.includes('PRIVATE') && !sent.includes('#400'), sent);
  assert.match(sent, /The \[ORG_1\] lease and the \[ORG_1\] down the hall\. The END of it\./);
});
