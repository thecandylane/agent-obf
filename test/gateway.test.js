// The gateway against fake OpenAI and Anthropic servers: the upstream never sees a real value, and the client
// gets the real values back, streamed or not.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createGateway, streamRestorer } from '../src/gateway.js';

const seen = [];
const fake = createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  seen.push({ url: req.url, body, auth: req.headers.authorization ?? req.headers['x-api-key'] });
  const reply = 'Tell [PERSON_1] that [ORG_1] approved it; Person 1 can call [PHONE_1]. [PERSON_7] is unknown.';
  if (body.stream && req.url.includes('chat')) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const piece of reply.match(/.{1,7}/g)) res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: piece } }] })}\n\n`);
    return res.end('data: [DONE]\n\n');
  }
  if (body.stream) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\n`);
    for (const piece of reply.match(/.{1,5}/g)) res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } })}\n\n`);
    res.write(`event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\n`);
    return res.end(`event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`);
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(req.url.includes('chat') ? { choices: [{ index: 0, message: { role: 'assistant', content: reply } }] } : { content: [{ type: 'text', text: reply }] }));
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
const upstream = `http://127.0.0.1:${fake.address().port}`;
const gw = createGateway({ upstreams: { openai: upstream, anthropic: upstream }, audit: null });
await new Promise((r) => gw.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${gw.address().port}`;
after(() => { fake.close(); gw.close(); });

const MSG = 'Dr. Maria Thibodeaux at Egret Energy LLC wants it; call her at 504-555-0142.';
const WANT = 'Tell Maria Thibodeaux that Egret Energy LLC approved it; Maria Thibodeaux can call 504-555-0142. [PERSON_7] is unknown.';
const sse = async (res) => (await res.text()).split('\n').filter((l) => l.startsWith('data: ') && l !== 'data: [DONE]').map((l) => JSON.parse(l.slice(6)));

test('OpenAI: scrubbed out, restored back, and the key is never stored', async () => {
  const res = await fetch(`${base}/v1/chat/completions`, { method: 'POST', headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'x', messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: MSG }] }) });
  const j = await res.json();
  const sent = seen.at(-1);
  assert.equal(sent.body.messages[1].content, 'Dr. [PERSON_1] at [ORG_1] wants it; call her at [PHONE_1].');
  assert.equal(sent.auth, 'Bearer test');
  assert.equal(j.choices[0].message.content, WANT);
});

test('Anthropic: system and content blocks scrubbed; a later turn keeps the same placeholders', async () => {
  const body = { model: 'x', max_tokens: 10, system: [{ type: 'text', text: 'Client: Egret Energy LLC.' }],
    messages: [{ role: 'user', content: [{ type: 'text', text: MSG }] }, { role: 'assistant', content: 'Noted, Maria Thibodeaux.' }, { role: 'user', content: 'And Teche Consulting Group?' }] };
  const j = await (await fetch(`${base}/v1/messages`, { method: 'POST', headers: { 'x-api-key': 'k', 'anthropic-version': '2023-06-01' }, body: JSON.stringify(body) })).json();
  const sent = seen.at(-1).body;
  assert.equal(sent.system[0].text, 'Client: [ORG_1].'); // the period stays, so it comes back
  assert.equal(sent.messages[0].content[0].text, 'Dr. [PERSON_1] at [ORG_1] wants it; call her at [PHONE_1].');
  assert.equal(sent.messages[1].content, 'Noted, [PERSON_1].');
  assert.equal(sent.messages[2].content, 'And [ORG_2]?');
  assert.ok(!JSON.stringify(sent).includes('Thibodeaux'));
  assert.equal(j.content[0].text, WANT);
});

test('streamed answers are restored even when a placeholder is split across chunks', async () => {
  for (const [path, headers] of [['/v1/chat/completions', {}], ['/v1/messages', { 'anthropic-version': '2023-06-01' }]]) {
    const res = await fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify({ model: 'x', stream: true, max_tokens: 10, messages: [{ role: 'user', content: MSG }] }) });
    const events = await sse(res);
    const text = events.map((e) => e.choices?.[0]?.delta?.content ?? (e.type === 'content_block_delta' ? e.delta.text : '')).join('');
    assert.equal(text, WANT, path);
  }
});

test('the stream restorer holds back only what could still become a placeholder', () => {
  const r = streamRestorer({ map: { PERSON_1: 'Ann Lee' } });
  assert.equal(r.push('Hi [PERS'), 'Hi ');
  assert.equal(r.push('ON_1], how'), 'Ann Lee, ');
  assert.equal(r.flush(), 'how');
  // Markdown writers escape it; wherever the pieces are cut, the value comes back whole
  for (const t of ['Hi \\[PERSON\\_1\\], how', 'Hi PERSON\\_1, how', 'Hi [PERSON\\_1], how']) {
    for (let i = 1; i < t.length; i++) {
      const s = streamRestorer({ map: { PERSON_1: 'Ann Lee' } });
      assert.equal(s.push(t.slice(0, i)) + s.push(t.slice(i)) + s.flush(), 'Hi Ann Lee, how', `${t} cut at ${i}`);
    }
  }
});

test('block policy holds a request with a guess in it, and says why', async () => {
  const strict = createGateway({ upstreams: { openai: upstream }, policy: 'block', audit: null });
  await new Promise((r) => strict.listen(0, '127.0.0.1', r));
  const n = seen.length;
  const res = await fetch(`http://127.0.0.1:${strict.address().port}/v1/chat/completions`, { method: 'POST', body: JSON.stringify({ model: 'x', messages: [{ role: 'user', content: 'Ask Maria about it.' }] }) });
  strict.close();
  assert.equal(res.status, 422);
  assert.match((await res.json()).error.message, /thin evidence/);
  assert.equal(seen.length, n, 'nothing reached the model');
});

test('the last check before sending matches whole values only', async () => {
  const { leaks } = await import('../src/gateway.js');
  const key = { map: { PERSON_1: 'Ann', ORG_1: 'Egret Energy LLC' } };
  assert.equal(leaks({ m: 'the annual report for [PERSON_1]' }, key), false);
  assert.equal(leaks({ m: 'hi Ann' }, key), true);
  assert.equal(leaks({ m: 'EGRET ENERGY LLC paid' }, key), true);
});

test('review policy: held with an id, decided on the review page, then the resend goes through', async () => {
  const { createAdmin } = await import('../src/gateway-admin.js');
  const { mkdtempSync, readFileSync, statSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(`${tmpdir()}/agent-obf-review-`);
  const g = createGateway({ upstreams: { openai: upstream }, policy: 'review', audit: null, decisions: `${dir}/decisions.json` });
  const admin = createAdmin(g, { adminToken: 's3cret-token' });
  await new Promise((r) => g.listen(0, '127.0.0.1', r));
  await new Promise((r) => admin.listen(0, '127.0.0.1', r));
  const gw = `http://127.0.0.1:${g.address().port}`, ad = `http://127.0.0.1:${admin.address().port}`;
  const send = () => fetch(`${gw}/v1/chat/completions`, { method: 'POST', body: JSON.stringify({ model: 'x', messages: [{ role: 'user', content: 'Ask Maria about the Thursday call.' }] }) });
  const n = seen.length;
  const first = await send();
  assert.equal(first.status, 422);
  const { error } = await first.json();
  assert.equal(error.type, 'agent_obf_held');
  assert.equal(seen.length, n, 'nothing reached the model');
  // the review page: token and CSRF header required; the value is shown to the reviewer
  assert.equal((await fetch(`${ad}/api/held`, { headers: { 'x-agent-obf': 'review' } })).status, 401);
  assert.equal((await fetch(`${ad}/api/held`, { headers: { authorization: 'Bearer s3cret-token' } })).status, 403);
  const h = { authorization: 'Bearer s3cret-token', 'x-agent-obf': 'review', 'content-type': 'application/json' };
  const { held } = await (await fetch(`${ad}/api/held`, { headers: h })).json();
  assert.equal(held[0].id, error.review_id);
  assert.equal(held[0].items[0].value, 'Maria');
  assert.match(held[0].items[0].context, /Ask \[PERSON_1\] about/);
  assert.equal((await fetch(`${ad}/api/held/${error.review_id}`, { method: 'POST', headers: h, body: '{"values":{}}' })).status, 400, 'every value needs a decision');
  assert.equal((await fetch(`${ad}/api/held/${error.review_id}`, { method: 'POST', headers: h, body: JSON.stringify({ values: { PERSON_1: 'hide' } }) })).status, 200);
  if (process.platform !== 'win32') assert.equal(statSync(`${dir}/decisions.json`).mode & 0o777, 0o600);
  assert.equal(JSON.parse(readFileSync(`${dir}/decisions.json`, 'utf8')).hide[0].value, 'Maria');
  // resent: now on the firm's list, so it goes, scrubbed
  const second = await send();
  assert.equal(second.status, 200);
  assert.ok(!JSON.stringify(seen.at(-1).body).includes('Maria'));
  g.close(); admin.close();
});

test('the review page refuses to listen beyond this machine without a token or a proxy', async () => {
  const { createAdmin } = await import('../src/gateway-admin.js');
  assert.throws(() => createAdmin(createGateway({ audit: null }), { admin: '0.0.0.0:8788' }), /adminToken/);
});
