// Seventh Strix run against the gateway (range/strix_runs/gw-8787_a9c7): a value hard-wrapped inside a quote, list or
// table (#2), the halves of a found value with a paragraph between them (#7), and one client taking every scrub
// worker (#14).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createGateway, scrubPool, scrubRequest } from '../src/gateway.js';

const seen = [];
const fake = createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  seen.push(Buffer.concat(chunks).toString());
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: 'ok' } }] }));
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
const upstream = `http://127.0.0.1:${fake.address().port}`;
after(() => fake.close());

const msgs = (...cs) => ({ model: 'gpt-4o', messages: cs.map((content) => ({ role: 'user', content })) });
const split = async (...cs) => (await scrubRequest('openai', msgs(...cs), {})).split;
const prose = (n) => 'The board met on Tuesday and agreed the budget for the next quarter with minor changes. '.repeat(n);

test('r7 #2 a value hard-wrapped inside a quote, a list or a table is refused', async () => {
  for (const t of ['> 337-555-\n> 0142', '> 123-45-\n> 6789', '* 337-555-\n* 0142', '- 337-555-\n- 0142', '+ 337-555-\n+ 0142',
    '1. 123-45-\n2. 6789', '1) 123-45-\n2) 6789', '>> 337-555-\n>> 0142', '> > 123-45-\n> > 6789', '| 337-555- |\n| 0142 |',
    '| 123-45- |\n| 6789 |', '> write to maria@egret-\n> energy.example today', '  * call 337-555-\n  * 0142 tonight'])
    assert.notDeepEqual(await split(t), [], JSON.stringify(t));
  // markup around ordinary lines still passes, and a "-" or digit that belongs to a value is not taken for a marker
  for (const t of ['> Thanks for the memo.\n> See you Monday.', '* apples\n* pears', '1. Open the file\n2. Save it', '- 2024 budget\n- 2025 plan',
    '| Name | Amount |\n| Ellis | 1,200.50 |\n| Teche | 340.00 |', 'Copy of Driver\'s License\n2. Copy of Bank Statement\n3. Pay stubs', '> 58 | 59\n> 70 | 683'])
    assert.deepEqual(await split(t), [], JSON.stringify(t));
});

test('r7 #7 the halves of a found value are refused however much text sits between them', async () => {
  const pad = (n) => 'abc '.repeat(n).slice(0, n);
  for (const n of [299, 300, 2000, 20_000])
    assert.ok((await split('mthibodeaux@egret-energy.example', 'mthibodeaux@', pad(n), 'egret-energy.example')).includes('EMAIL'), `${n} between`);
  assert.ok((await split('mthibodeaux@egret-energy.example', 'mthibodeaux@', 'a', 'b', 'c', 'd', 'e', 'f', 'egret-energy.example')).includes('EMAIL'));
  assert.notDeepEqual(await split('call 337-555-0142', 'it is 337-555-', pad(1000), '0142, ok'), []);
  // a found value and ordinary talk around it is not a split
  assert.deepEqual(await split('Call Maria Thibodeaux at 337-555-0142.', 'Sure.', 'Thanks, and 555 more.', 'Done.'), []);
});

test('r7 #14 one client cannot take every scrub worker; another client\'s request still runs', async () => {
  const pool = scrubPool({ size: 2, queue: 64, timeout: 120_000 });
  after(() => pool.close());
  const done = [];
  const big = Buffer.from(JSON.stringify(msgs(prose(6000))));
  const a = [0, 1, 2].map(() => pool.scrub('openai', big, {}, 'a').then((r) => { done.push('a'); return r; }));
  await new Promise((r) => setTimeout(r, 50));
  const b = await pool.scrub('openai', Buffer.from(JSON.stringify(msgs('hello'))), {}, 'b');
  done.push('b');
  assert.ok(!b.busy && !b.limited, JSON.stringify(b));
  assert.equal(done[0], 'b', 'the small request ran beside the large ones, not behind them');
  for (const r of await Promise.all(a)) assert.ok(!r.busy && !r.limited);
  // past its share of the queue, a client's request is refused at once; others are not
  const small = Buffer.from(JSON.stringify(msgs(prose(200))));
  const many = await Promise.all(Array.from({ length: 24 }, () => pool.scrub('openai', small, {}, 'a')));
  assert.ok(many.some((r) => r.limited), 'one client was capped');
  assert.ok(!(await pool.scrub('openai', small, {}, 'b')).limited);
});

test('r7 #14 the gateway answers 429 to the client over its share, and sends nothing for it', async () => {
  const g = createGateway({ upstreams: { openai: upstream }, audit: null, scrubWorkers: 1, scrubQueue: 4 });
  await new Promise((r) => g.listen(0, '127.0.0.1', r));
  after(() => g.close());
  const url = `http://127.0.0.1:${g.address().port}/v1/chat/completions`;
  const n = seen.length;
  const res = await Promise.all([0, 1, 2, 3].map(() => fetch(url, { method: 'POST', body: JSON.stringify(msgs(prose(4000))) })));
  const codes = res.map((r) => r.status).sort();
  assert.deepEqual(codes, [200, 200, 429, 429]);
  assert.match((await res.find((r) => r.status === 429).json()).error.message, /this client/);
  assert.equal(seen.length, n + 2);
});

// many short messages after one long one: each string's checks cost its own text, not every value found before it
const many = (n) => msgs(Array.from({ length: n }, (_, i) => `337-555-${String(i).padStart(4, '0')}`).join(', '),
  ...Array.from({ length: n }, (_, i) => `item ${i} costs 1${i}`));
test('r7 split: the check stays linear in the number of messages and values', async () => {
  const time = async (n) => { const t0 = Date.now(); await scrubRequest('openai', many(n), {}); return Date.now() - t0; };
  await time(20); // warm up
  const small = await time(150), large = await time(600);
  // relative, not a fixed number: four times the request may take about four times as long, never sixteen
  assert.ok(large < 8 * Math.max(small, 50), `150 messages took ${small} ms, 600 took ${large} ms`);
});

test('r7 split: a number ending one message and an ordinary word starting the next are not one value', async () => {
  for (const m of [['We met in 2024', 'Thanks for that.'], ['Room 1204', 'next please'], ['see you then', '2024 plans attached']])
    assert.deepEqual(await split(...m), [], JSON.stringify(m));
  assert.deepEqual((await scrubRequest('openai', many(250), {})).split, []);
  // an id cut between its letters and digits still is
  for (const m of [['ID A7B9', 'C2D4 please'], ['ref AB12', 'CD34']]) assert.notDeepEqual(await split(...m), [], JSON.stringify(m));
});
