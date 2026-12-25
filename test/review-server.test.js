// `agent-obf review`: who the server answers, what it saves, and the word list it keeps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { chmodSync, mkdtempSync, readFileSync, statSync, symlinkSync, lstatSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveReview, wordSaver } from '../src/review-server.js';

const dir = mkdtempSync(join(tmpdir(), 'agent-obf-review-'));
const ask = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((ok, no) => {
  const r = request(url, { method, headers }, (res) => { let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => ok({ status: res.statusCode, headers: res.headers, text: t })); });
  r.on('error', no); r.end(body);
});

test('only this address with its token is answered, and only from its own page', async (t) => {
  const saved = [], keys = [];
  const { url, close } = await serveReview({ doc: { name: 'memo.txt', text: 'Simple Truth', found: [], terms: [] }, saveWords: (...w) => { saved.push(w); return []; }, saveKey: (k) => keys.push(k) });
  t.after(close);
  const u = new URL(url);
  assert.equal(u.hostname, '127.0.0.1');
  const page = await ask(url);
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'], /default-src 'none'; script-src 'self'; connect-src 'self';.*frame-ancestors 'none'/);
  assert.equal(page.headers['cache-control'], 'no-store');
  assert.doesNotMatch(page.text, /<meta http-equiv|<script>|Simple Truth/, 'no inline script, no document in the page itself');
  assert.equal(JSON.parse((await ask(`${url}doc`)).text).text, 'Simple Truth');
  for (const p of ['app.js', 'web/entry.js', 'src/index.js']) assert.match((await ask(url + p)).headers['content-type'], /javascript/, p);
  // no token, a wrong one, another name for this address, a file that is not the page's
  assert.equal((await ask(`${u.origin}/doc`)).status, 404);
  assert.equal((await ask(`${u.origin}/${'0'.repeat(48)}/doc`)).status, 404);
  assert.equal((await ask(`${url}doc`, { headers: { host: `rebound.example:${u.port}` } })).status, 404);
  for (const p of ['src/../package.json', 'src/%2e%2e/package.json', 'package.json', 'file', 'src/detect/registry.js']) assert.equal((await ask(url + p)).status, 404, p);
  // saving
  const put = (path, body, headers = {}) => ask(url + path, { method: 'PUT', body: typeof body === 'string' ? body : JSON.stringify(body), headers });
  assert.equal((await put('words', { words: [] }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await put('words', { words: [{ word: 'Simple Truth', type: 'ORG', more: 1 }], gone: ['Group Seven'] }, { origin: u.origin })).status, 200);
  assert.deepEqual(saved, [[[{ word: 'Simple Truth', type: 'ORG' }], ['Group Seven']]]);
  for (const bad of ['{', [], { a: 1 }, { words: [{ word: 'a\nb = ORG', type: 'ORG' }] }, { words: [{ word: 'ab', type: 'ORG\nx' }] }, { words: [null] }, { words: [], gone: ['a\nb'] }]) assert.equal((await put('words', bad)).status, 400);
  assert.equal((await put('key', { version: 1, map: { ORG_1: 'Simple Truth' } })).status, 200);
  for (const bad of [{}, { map: { '../x': 'a' } }, { map: { ORG_1: 2 } }, { map: ['a'] }]) assert.equal((await put('key', bad)).status, 400);
  assert.deepEqual(keys, [{ version: 1, map: { ORG_1: 'Simple Truth' } }]);
  assert.equal((await ask(`${url}words`, { method: 'POST', body: '[]' })).status, 405);
});

test('words join the list, come out again, and leave everyone else\'s lines alone', () => {
  const file = join(dir, 'client.txt'), link = join(dir, 'link.txt');
  writeFileSync(file, '# Kroger\nTeche Consulting = ORG\n'); chmodSync(file, 0o640); symlinkSync(file, link);
  const save = wordSaver(link), now = () => readFileSync(file, 'utf8');
  save([{ word: 'Simple Truth', type: 'ORG' }]);
  assert.equal(now(), '# Kroger\nTeche Consulting = ORG\nSimple Truth = ORG\n');
  writeFileSync(file, `${now()}Added Meanwhile = ORG\n`);
  save([{ word: 'Simple Truth', type: 'ORG' }, { word: 'a = b', type: 'ORG' }, { word: 'teche consulting', type: 'ORG' }]);
  assert.equal(now(), '# Kroger\nTeche Consulting = ORG\nAdded Meanwhile = ORG\nSimple Truth = ORG\na = b = ORG\n');
  // a word a line cannot hold is reported, not written as something else (this one would have hidden every "Group")
  assert.deepEqual(save([{ word: 'Group #4', type: 'ORG' }]), ['Group #4']);
  assert.equal(now(), '# Kroger\nTeche Consulting = ORG\nAdded Meanwhile = ORG\n');
  assert.ok(lstatSync(link).isSymbolicLink());
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o640);
  const fresh = join(dir, 'new/list.txt'), s = wordSaver(fresh);
  s([]); assert.throws(() => statSync(fresh), 'nothing to save, no file');
  s([{ word: 'Simple Truth', type: 'ORG' }]);
  assert.equal(readFileSync(fresh, 'utf8'), 'Simple Truth = ORG\n');
  if (process.platform !== 'win32') assert.equal(statSync(fresh).mode & 0o777, 0o600);
  s([]); assert.equal(readFileSync(fresh, 'utf8'), '');
});

test('a word left in is remembered, and hiding it again takes its line out', () => {
  const file = join(dir, 'left.txt'), now = () => readFileSync(file, 'utf8');
  writeFileSync(file, '# Kroger\nGroup Seven = KEEP\nTeche Consulting = ORG\n');
  const save = wordSaver(file);
  save([{ word: 'Simple Truth', type: 'KEEP' }]);
  assert.equal(now(), '# Kroger\nGroup Seven = KEEP\nTeche Consulting = ORG\nSimple Truth = KEEP\n');
  save([], ['Group Seven']);
  assert.equal(now(), '# Kroger\nTeche Consulting = ORG\n');
  save([]); // left in after all: its own line, where it was
  assert.equal(now(), '# Kroger\nGroup Seven = KEEP\nTeche Consulting = ORG\n');
  save([{ word: 'group seven', type: 'ORG' }]); // hidden now: the line that left it in goes
  assert.equal(now(), '# Kroger\nTeche Consulting = ORG\ngroup seven = ORG\n');
});

test('review refuses stdin and a key already there', () => {
  const cli = fileURLToPath(new URL('../bin/agent-obf.js', import.meta.url)), memo = join(dir, 'memo.txt');
  writeFileSync(memo, 'Hello.'); writeFileSync(`${memo}.key.json`, '{}');
  const run = (...a) => spawnSync('node', [cli, 'review', ...a, '--no-open'], { encoding: 'utf8', input: '', timeout: 20_000, env: { PATH: process.env.PATH, HOME: dir } });
  assert.match(run().stderr, /needs a file/);
  const r = run(memo); assert.equal(r.status, 1); assert.match(r.stderr, /exists; pass --force/);
});
