// Fourth Strix run against the gateway: numbers in fields sent as written, a stray byte in front of ciphertext, a
// later review decision overriding an earlier one, a long value in the last check, and scrubbing off the event loop.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGateway, leaks, scrubRequest } from '../src/gateway.js';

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
const post = (gw, path, body) => fetch(gw + path, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });
const chat = (extra) => ({ model: 'gpt', messages: [{ role: 'user', content: 'review the file' }], ...extra });

test('#0 a number in a field sent as written is checked: known settings in range pass, anything else is refused', async () => {
  for (const extra of [{ id: 4471920385 }, { seed: 123456789 }, { index: 3375550142 }, { max_tokens: 4471920385 }, { temperature: 5 }, { model: 4471920385 }, { tool_call_id: 7 }])
    await assert.rejects(scrubRequest('openai', chat(extra), {}), /field/, JSON.stringify(extra));
  const ok = { max_tokens: 1024, temperature: 0.7, top_p: 1, top_k: 40, n: 1, seed: 42, presence_penalty: -1.5, top_logprobs: 5, stream: true };
  assert.deepEqual((await scrubRequest('openai', chat(ok), {})).body, chat(ok));
  const { url } = await serve({});
  const n = seen.length;
  assert.equal((await post(url, '/v1/chat/completions', chat({ id: 4471920385 }))).status, 500);
  assert.equal(seen.length, n, 'nothing reached the model');
});

test('#2 stray bytes around text in a signature or redacted_thinking block do not hide it', async () => {
  const PII = Buffer.from('Dr. Maria Thibodeaux, maria@egret-energy.example, 337-555-0142, acct 4471920385, SSN 123-45-6789');
  const u16 = Buffer.from(PII.toString('latin1'), 'utf16le');
  const req = (sig, redacted) => ({ model: 'claude-x', max_tokens: 8, messages: [
    { role: 'assistant', content: [redacted ? { type: 'redacted_thinking', data: sig } : { type: 'thinking', thinking: 'checked', signature: sig }, { type: 'text', text: 'done' }] },
    { role: 'user', content: 'continue' }] });
  // pseudo-random bytes, the same every run
  const noise = (n, seed) => { const o = []; for (let h = seed; o.length < n;) { h = createHash('sha256').update(h).digest('hex'); o.push(...Buffer.from(h, 'hex')); } return Buffer.from(o.slice(0, n)); };
  const ff = Buffer.from([0xff]);
  for (const b of [Buffer.concat([ff, PII]), Buffer.concat([PII, ff]), Buffer.concat([noise(301, 'a'), PII, noise(300, 'b')]), Buffer.concat([ff, u16]), Buffer.concat([noise(301, 'c'), Buffer.from(u16).swap16(), ff])]) {
    await assert.rejects(scrubRequest('anthropic', req(b.toString('base64')), {}), /signature decodes to text/);
    await assert.rejects(scrubRequest('anthropic', req(b.toString('base64'), true), {}), /redacted_thinking block decodes to text/);
  }
  // ciphertext-like bytes still go
  for (const seed of ['x', 'y', 'z']) await scrubRequest('anthropic', req(noise(8000, seed).toString('base64'), true), {});
});

test('#4 review decisions are last-write-wins: a later hide revokes an earlier keep, and the reverse', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'agent-obf-')), 'decisions.json');
  const { g, url } = await serve({ policy: 'review', decisions: file });
  const ask = () => post(url, '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'Ask Maria about it.' }] });
  assert.equal((await ask()).status, 422);
  assert.equal((await ask()).status, 422);
  const [a, b] = g.held();
  const id = a.items[0].id;
  g.review(a.id, { [id]: 'keep' }, 'first');
  g.review(b.id, { [id]: 'hide' }, 'second');
  const d = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(d.keep, []);
  assert.equal(d.hide.length, 1);
  assert.equal(d.hide[0].by, 'second');
  assert.equal((await ask()).status, 200);
  assert.ok(!seen.at(-1).body.includes('Maria'), 'a hidden value never reaches the model');
  // the reverse: hide, then keep, and the value goes as written
  const { g: g3, url: u3 } = await serve({ policy: 'review' });
  const ask3 = () => post(u3, '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'Ask Maria about it.' }] });
  await ask3(); await ask3();
  const [c, e] = g3.held();
  g3.review(c.id, { [id]: 'hide' }, 'first');
  g3.review(e.id, { [id]: 'keep' }, 'second');
  assert.equal((await ask3()).status, 200);
  assert.ok(seen.at(-1).body.includes('Maria'));
  // a file that already holds both (written before this fix): the later decision wins
  const t0 = '2026-01-01T00:00:00.000Z', t1 = '2026-02-01T00:00:00.000Z';
  writeFileSync(file, JSON.stringify({ keep: [{ value: 'Maria', type: 'PERSON', by: 'x', at: t0 }], hide: [{ value: 'Maria', type: 'PERSON', by: 'y', at: t1 }] }));
  const { url: u2 } = await serve({ policy: 'review', decisions: file });
  assert.equal((await post(u2, '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content: 'Ask Maria about it.' }] })).status, 200);
  assert.ok(!seen.at(-1).body.includes('Maria'));
});

test('#14 the last check handles a value of any length, by plain search with whole-word edges', () => {
  const big = 'QUJD'.repeat(10_000);
  assert.equal(leaks({ m: 'nothing here' }, { map: { SECRET_1: big } }), false);
  assert.equal(leaks({ m: `x ${big} y` }, { map: { SECRET_1: big } }), true);
  assert.equal(leaks({ m: 'the annual report' }, { map: { PERSON_1: 'Ann' } }), false);
  assert.equal(leaks({ m: 'ask ann, then Li' }, { map: { PERSON_1: 'Ann' } }), true);
  assert.equal(leaks({ m: 'a link here' }, { map: { PERSON_1: 'Li' } }), false);
  assert.equal(leaks({ m: 'Ann-Li' }, { map: { PERSON_1: 'Li' } }), true);
});

const prose = (n) => 'The board met on Tuesday and agreed the budget for the next quarter with minor changes. '.repeat(n);

test('#15 scrubbing runs off the event loop: a large request does not stall the gateway', async () => {
  const { url } = await serve({ scrubWorkers: 2 });
  let last = Date.now(), gap = 0;
  const tick = setInterval(() => { const t = Date.now(); gap = Math.max(gap, t - last); last = t; }, 10);
  const b0 = Date.now();
  const big = post(url, '/v1/chat/completions', chat({ messages: [{ role: 'user', content: prose(12_000) }] }));
  await new Promise((r) => setTimeout(r, 100));
  const t0 = Date.now();
  assert.equal((await post(url, '/v1/chat/completions', chat())).status, 200);
  const small = Date.now() - t0;
  assert.equal((await big).status, 200);
  const bigTook = Date.now() - b0;
  clearInterval(tick);
  assert.ok(gap < 400, `event loop stalled ${gap} ms`);
  // relative, not a fixed number: the whole suite runs at once and a busy machine slows both requests alike
  assert.ok(small < Math.max(400, bigTook / 3), `a small request waited ${small} ms while the large one took ${bigTook} ms`);
});

test('#15 the scrub queue and each request\'s time are bounded: past them the gateway answers 503', async () => {
  const { url } = await serve({ scrubWorkers: 1, scrubTimeoutMs: 2000 });
  const n = seen.length;
  assert.equal((await post(url, '/v1/chat/completions', chat({ messages: [{ role: 'user', content: prose(80_000) }] }))).status, 503);
  assert.equal(seen.length, n);
  assert.equal((await post(url, '/v1/chat/completions', chat())).status, 200, 'the worker was replaced');
  const { url: q } = await serve({ scrubWorkers: 1, scrubQueue: 0 });
  const codes = await Promise.all([0, 1, 2].map(() => post(q, '/v1/chat/completions', chat({ messages: [{ role: 'user', content: prose(4000) }] })).then((r) => r.status)));
  assert.deepEqual(codes.sort(), [200, 503, 503]);
});

test('#15 model detectors (config.find) still run for a scrub in a worker', async () => {
  const asked = [];
  const find = async (t) => { asked.push(t); const f = t.includes('Zephyrine') ? [{ text: 'Zephyrine', type: 'PERSON' }] : []; f.failed = []; return f; };
  const { url } = await serve({ find });
  assert.equal((await post(url, '/v1/chat/completions', chat({ messages: [{ role: 'user', content: 'Zephyrine signed it.' }] }))).status, 200);
  assert.ok(asked.length);
  assert.ok(!seen.at(-1).body.includes('Zephyrine'));
  const broken = async () => { const f = []; f.failed = ['m: down']; return f; };
  const { url: b } = await serve({ find: broken });
  const r = await post(b, '/v1/chat/completions', chat());
  assert.equal(r.status, 500);
  assert.match((await r.json()).error.message, /model detector failed: m: down/);
});
