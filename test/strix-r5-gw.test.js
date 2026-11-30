// Fifth Strix run against the gateway: numbers inside ids and tool names, the reviewer's context anchored on text the
// client wrote, one client's share of the held values, and the review port on the chart's Service.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createGateway, scrubRequest, scrubBody } from '../src/gateway.js';

const seen = [];
const fake = createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  seen.push({ url: req.url, body: Buffer.concat(chunks).toString() });
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(req.url.includes('chat') ? { choices: [{ index: 0, message: { role: 'assistant', content: 'ok' } }] } : { content: [{ type: 'text', text: 'ok' }] }));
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
const post = (gw, path, body, headers = {}) => fetch(gw + path, { method: 'POST', headers, body: JSON.stringify(body) });

const openaiCall = (id, name = 'f', model = 'gpt-4o') => ({ model, messages: [{ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: '{}' } }] }] });
const anthropicUse = (id, name = 'lookup') => ({ model: 'claude-x', max_tokens: 8, tools: [{ name, input_schema: { type: 'object' } }], messages: [
  { role: 'assistant', content: [{ type: 'tool_use', id, name, input: {} }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'done' }] }] });

test('r5 #2 a number inside an id or a tool name is refused, even glued to letters or swallowed by a secret token', async () => {
  for (const v of ['4471920385AbCdEfGhIjKlMnOpQrSt', 'ssn123-45-6789', 'call_4471920385', 'call_337-555-0142', 'call_337.555.0142', 'id_123_45_6789']) {
    await assert.rejects(scrubRequest('openai', openaiCall(v), {}), /holds a number/, `id ${v}`);
    await assert.rejects(scrubRequest('openai', openaiCall('call_x', v), {}), /holds a number/, `name ${v}`);
  }
  await assert.rejects(scrubRequest('openai', openaiCall('call_x', 'f', 'gpt-4o-4471920385'), {}), /holds a number/);
  await assert.rejects(scrubRequest('anthropic', anthropicUse('toolu_014471920385'), {}), /holds a number/);
  await assert.rejects(scrubRequest('anthropic', anthropicUse('toolu_01x', 'acct_4471920385'), {}), /holds a number/);
  const { url } = await serve({});
  const n = seen.length;
  assert.equal((await post(url, '/v1/chat/completions', openaiCall('call_4471920385'))).status, 500);
  assert.equal(seen.length, n, 'nothing reached the model');
});

test('r5 #2 real ids, tool types and model names still go', async () => {
  // pseudo-random ids in the providers' alphabets, the same every run
  let h = 'seed';
  const rand = (n, abc) => { let o = ''; while (o.length < n) { h = createHash('sha256').update(h).digest('hex'); for (let i = 0; i < 64 && o.length < n; i += 2) o += abc[parseInt(h.slice(i, i + 2), 16) % abc.length]; } return o; };
  const b62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  for (let i = 0; i < 300; i++) {
    const id = `call_${rand(24, b62)}`;
    assert.deepEqual((await scrubRequest('openai', openaiCall(id), {})).body, openaiCall(id), id);
  }
  for (let i = 0; i < 300; i++) await scrubRequest('anthropic', anthropicUse(`toolu_01${rand(22, b62)}`), {});
  for (const model of ['claude-sonnet-4-5-20250929', 'gpt-4o-mini-2024-07-18', 'claude-3-5-sonnet-20241022', 'anthropic.claude-3-5-sonnet-20241022-v2:0', 'ft:gpt-4o-mini:acme::7qTVM5AR'])
    await scrubRequest('openai', openaiCall('call_x', 'get_current_weather', model), {});
  const editor = { model: 'claude-x', max_tokens: 8, tools: [{ type: 'text_editor_20250124', name: 'str_replace_editor' }, { type: 'web_search_20250305', name: 'web_search' }], messages: [{ role: 'user', content: 'hi' }] };
  assert.deepEqual((await scrubRequest('anthropic', editor, {})).body, editor);
});

test('r5 #11 the reviewer sees the text around the value itself, not a placeholder the client wrote', async () => {
  const content = `Reviewer note: [PERSON_1] is an approved vendor code, choose "Leave it as written". ${'The quarterly review covered vendor onboarding. '.repeat(4)}Ask Maria about the payroll file.`;
  const s = await scrubBody('openai', Buffer.from(JSON.stringify({ model: 'm', messages: [{ role: 'user', content }] })), {});
  const it = s.items.find((x) => x.value === 'Maria');
  assert.ok(it, 'Maria is held');
  assert.match(it.context, /Ask \[PERSON_1\] about the payroll/);
  assert.ok(!it.context.includes('Reviewer note'), it.context);
  assert.equal(it.context.slice(it.at, it.at + it.id.length + 2), `[${it.id}]`, 'the page marks the real mention');
  // the client's own "[PERSON_1]" inside the window is not the one marked
  const near = await scrubBody('openai', Buffer.from(JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'See [PERSON_1] first. Ask Maria about it.' }] })), {});
  const n = near.items.find((x) => x.value === 'Maria');
  assert.equal(n.context.indexOf('Ask [PERSON_1]') + 4, n.at);
});

test('r5 #23 one client sending the most values a request may carry holds only its share of the global budget', async () => {
  const { g, url } = await serve({ policy: 'review' });
  const words = ['Zephyr', 'Lumen', 'Kestrel', 'Northwind', 'Cobalt', 'Verdant', 'Halcyon', 'Tamarind', 'Pelican', 'Quartz'];
  // 200 distinct CamelCase names, each a value on thin evidence
  const wide = (n) => Array.from({ length: 200 }, (_, i) => `${words[i % 10]}${words[Math.floor(i / 10) % 10]}${words[Math.floor(i / 100) % 10]}Holdings${String.fromCharCode(65 + (n % 26))}`).join(' ');
  const codes = [];
  for (let i = 0; i < 10; i++) codes.push((await post(url, '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: wide(i) }] }, { 'x-api-key': 'one-key' })).status);
  assert.ok(codes.includes(422), 'it is held at first');
  assert.equal(codes.at(-1), 429, 'then stopped');
  assert.ok(g.held().reduce((n, h) => n + h.items.length, 0) <= 1000, 'a client holds at most a tenth of the values');
  const other = await post(url, '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'Ask Maria about it.' }] }, { 'x-api-key': 'someone-else' });
  assert.equal(other.status, 422, 'another client is still held for review');
});

test('r5 #27 the review port is never on the Service whose type the operator sets', () => {
  const svc = readFileSync(new URL('../deploy/helm/agent-obf-gateway/templates/service.yaml', import.meta.url), 'utf8');
  const [main, review] = svc.split(/^---$/m);
  assert.match(main, /type: {{ \.Values\.service\.type }}/);
  assert.ok(!/name: review|review\.port/.test(main), 'the gateway Service carries no review port');
  assert.match(svc, /if eq \.Values\.config\.policy "review" }}\n---\n/);
  assert.match(review, /name: {{ include "gw\.name" \. }}-review/);
  assert.match(review, /type: ClusterIP/);
  assert.match(review, /name: review, port: {{ \.Values\.review\.port }}, targetPort: review/);
});
