// Third Strix run against the gateway: a thin value in a field sent as written goes to review, the last check folds
// look-alikes, a UTF-16 signature is read as text, the query and headers are checked, and one client cannot fill the
// review queue.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createGateway, leaks, scrubRequest } from '../src/gateway.js';

// the fake model API records what reached it
const seen = [];
const fake = createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  seen.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() });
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
const tool = (name) => ({ model: 'm', messages: [{ role: 'user', content: 'hi' }], tools: [{ type: 'function', function: { name, parameters: { type: 'object' } } }] });

test('#5 a thin value in a field sent as written is held under review and refused under block, never sent', async () => {
  const { g, url } = await serve({ policy: 'review' });
  const n = seen.length;
  const r = await post(url, '/v1/chat/completions', tool('Maria_report'));
  assert.equal(r.status, 422);
  assert.equal((await r.json()).error.type, 'agent_obf_held');
  assert.equal(g.held()[0].items[0].value, 'Maria');
  assert.equal(seen.length, n, 'nothing reached the model');
  const { url: b } = await serve({ policy: 'block' });
  assert.equal((await post(b, '/v1/chat/completions', tool('Maria_report'))).status, 422);
  assert.equal(seen.length, n);
  // flag refuses it too (it cannot be hidden there); a plain tool name passes under every policy
  const { url: f } = await serve({});
  assert.equal((await post(f, '/v1/chat/completions', tool('Maria_report'))).status, 422);
  // a whole name written for a machine is not thin (r5 #22): refused outright under every policy, never sent
  for (const u of [url, b, f]) assert.equal((await post(u, '/v1/chat/completions', tool('Maria_Thibodeaux'))).status, 500);
  assert.equal(seen.length, n);
  assert.equal((await post(f, '/v1/chat/completions', tool('get_weather'))).status, 200);
  assert.equal((await post(b, '/v1/chat/completions', tool('get_weather'))).status, 200);
});

test('#6 the last check folds invisible and look-alike characters before comparing', async () => {
  const key = { map: { PERSON_1: 'Maria Thibodeaux' } };
  for (const v of ['maria​ thibodeaux', 'marіa thibodeaux', 'ma­ria thibodeaux', 'ｍaria thibodeaux', 'mar‌ia thibodeaux'])
    assert.equal(leaks({ m: `Later ${v} emailed.` }, key), true, JSON.stringify(v));
  assert.equal(leaks({ m: 'Later [PERSON_1] emailed.' }, key), false);
  const { url } = await serve({});
  const n = seen.length;
  // a lower-case repeat, even split over a line, is hidden before the last check sees it (r6 #8, the name rules);
  // the leaks() checks above cover the last check itself
  const r = await post(url, '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'Maria Thibodeaux called about the invoice. Later maria​\nthibodeaux emailed.' }] });
  assert.equal(r.status, 200);
  assert.equal(seen.length, n + 1);
  assert.doesNotMatch(seen.at(-1).body, /thibodeaux/i);
});

test('#7 a signature or redacted data that decodes as UTF-16 text holding a value is refused', async () => {
  const PII = 'Dr. Maria Thibodeaux, maria@egret-energy.example, 337-555-0142, acct 4471920385, SSN 123-45-6789';
  const req = (sig, redacted) => ({ model: 'claude-x', max_tokens: 8, messages: [
    { role: 'assistant', content: [redacted ? { type: 'redacted_thinking', data: sig } : { type: 'thinking', thinking: 'checked the record', signature: sig }, { type: 'text', text: 'done' }] },
    { role: 'user', content: 'continue' }] });
  for (const enc of ['utf16le', 'utf16be']) {
    const bytes = Buffer.from(PII, 'utf16le');
    if (enc === 'utf16be') bytes.swap16();
    const sig = bytes.toString('base64');
    await assert.rejects(scrubRequest('anthropic', req(sig), {}), /signature decodes to text/, enc);
    await assert.rejects(scrubRequest('anthropic', req(sig, true), {}), /redacted_thinking block decodes to text/, enc);
  }
  // real ciphertext is not text in any of them, and still goes
  const opaque = Buffer.from(Array.from({ length: 96 }, (_, i) => (i * 97 + 13) % 256)).toString('base64');
  await scrubRequest('anthropic', req(opaque), {});
  await scrubRequest('anthropic', req(opaque, true), {});
});

test('#14 the query string and the forwarded headers carry nothing but known ids', async () => {
  const { url } = await serve({});
  const body = { model: 'm', max_tokens: 8, messages: [{ role: 'user', content: 'x' }] };
  const n = seen.length;
  assert.equal((await post(url, `/v1/chat/completions?client=${encodeURIComponent('Dr. Maria Thibodeaux')}&ssn=123-45-6789`, body)).status, 400);
  assert.equal((await post(url, '/v1/messages?beta=Maria', body)).status, 400);
  assert.equal((await post(url, '/v1/messages', body, { 'anthropic-beta': 'Dr. Maria Thibodeaux' })).status, 400);
  assert.equal((await post(url, '/v1/chat/completions', body, { 'openai-organization': 'Maria Thibodeaux' })).status, 400);
  assert.equal((await post(url, '/v1/chat/completions', body, { 'openai-project': 'maria@egret-energy.example' })).status, 400);
  const { url: t } = await serve({ terms: [{ word: 'Egret', type: 'ORG' }] });
  assert.equal((await post(t, '/v1/chat/completions', body, { 'openai-organization': 'org-Egret' })).status, 400);
  assert.equal((await post(t, '/v1/messages', body, { 'anthropic-beta': 'egret-2025-01-01' })).status, 400);
  assert.equal(seen.length, n, 'nothing reached the model');
  // what real clients send still goes
  assert.equal((await post(url, '/v1/messages?beta=true', body, { 'anthropic-beta': 'prompt-caching-2024-07-31,files-api-2025-04-14', 'anthropic-version': '2023-06-01' })).status, 200);
  assert.equal(seen.at(-1).url, '/v1/messages?beta=true');
  assert.equal(seen.at(-1).headers['anthropic-beta'], 'prompt-caching-2024-07-31,files-api-2025-04-14');
  assert.equal((await post(url, '/v1/chat/completions?api-version=2024-10-21', body, { 'openai-organization': 'org-AbC123xyz', 'openai-project': 'proj_Q1w2E3r4' })).status, 200);
  assert.equal(seen.at(-1).url, '/v1/chat/completions?api-version=2024-10-21');
});

test('#15 one client cannot fill the review queue for everyone', async () => {
  const { g, url } = await serve({ policy: 'review' });
  const ask = (k) => post(url, '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'Ask Maria about it.' }] }, { 'x-api-key': k });
  const codes = [];
  for (let i = 0; i < 60; i++) codes.push((await ask('attacker-key')).status);
  assert.equal(codes.filter((c) => c === 422).length, 50);
  assert.equal(codes.at(-1), 429);
  assert.equal((await ask('someone-else')).status, 422, 'another client is still held for review');
  assert.equal(g.held().length, 51);
  assert.ok(!JSON.stringify(g.held()).includes('attacker-key'), 'the review page never sees the key');
});

test('a real-shaped thinking signature is never refused as a split value', async () => {
  const { scrubRequest } = await import('../src/gateway.js');
  for (let i = 0; i < 200; i++) {
    const sig = Buffer.from(Array.from({ length: 300 }, () => Math.floor(Math.random() * 256))).toString('base64');
    const body = { model: 'claude-x', messages: [{ role: 'user', content: 'Summarize the memo.' }, { role: 'assistant', content: [{ type: 'thinking', thinking: 'The user wants a summary.', signature: sig }, { type: 'text', text: 'Here it is.' }] }, { role: 'user', content: 'Thanks, Ellis wants it shorter.' }] };
    assert.deepEqual((await scrubRequest('anthropic', body, {})).split, [], sig);
  }
});

test('sixteen bytes of ciphertext that read as text by chance do not refuse a signature; a value between such bytes does', async () => {
  const { scrubRequest } = await import('../src/gateway.js');
  const ask = (middle) => {
    const noise = (n) => Buffer.from(Array.from({ length: n }, (_, i) => 128 + ((i * 37) % 64))); // no byte of it starts a character
    const signature = Buffer.concat([noise(120), Buffer.from(middle), noise(120)]).toString('base64');
    return scrubRequest('anthropic', { model: 'claude-x', messages: [{ role: 'assistant', content: [{ type: 'thinking', thinking: 'ok', signature }, { type: 'text', text: 'Here it is.' }] }, { role: 'user', content: 'Thanks.' }] }, {});
  };
  for (const chance of ['LoSq~Va{P9hEkv\t~#', '1\\j&V63\tYcrGC\n.I', "RvnC|Vi;(7'Z5)&i"]) await ask(chance);
  for (const value of ['Maria Thibodeaux', '{SSN 123-45-6789', '~maria@egret.example|']) await assert.rejects(ask(value), /signature decodes to text/, value);
});
