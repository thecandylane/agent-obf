// The CLI's modes, run as a user runs them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cli = new URL('../bin/agent-obf.js', import.meta.url).pathname;
const t = mkdtempSync(join(tmpdir(), 'agent-obf-cli-'));
const run = (args, input) => spawnSync('node', [cli, ...args], { input, encoding: 'utf8', env: { ...process.env, HOME: t } });

test('scrub-dir: one key across a folder; surrogates restore', () => {
  mkdirSync(join(t, 'in/sub'), { recursive: true });
  writeFileSync(join(t, 'in/a.txt'), 'Dr. Maria Thibodeaux at Egret Energy LLC sent the memo.\n');
  writeFileSync(join(t, 'in/sub/b.md'), 'Maria wants the Egret numbers.\n');
  assert.equal(run(['scrub-dir', join(t, 'in'), '--out', join(t, 'out')]).status, 0);
  assert.equal(readFileSync(join(t, 'out/sub/b.md.txt'), 'utf8'), '[PERSON_1] wants the [ORG_1] numbers.\n');
  assert.equal(statSync(join(t, 'out.key.json')).mode & 0o777, 0o600);
  assert.equal(run(['scrub-dir', join(t, 'in'), '--out', join(t, 'in/x')]).status, 1, 'refuses to write inside the source');
  assert.equal(run(['scrub-dir', join(t, 'in'), '--out', join(t, 's'), '--surrogates', '--key', join(t, 's.key.json')]).status, 0);
  const fake = readFileSync(join(t, 's/a.txt.txt'), 'utf8');
  assert.ok(!/Thibodeaux|Egret/.test(fake), fake);
  writeFileSync(join(t, 'ans.txt'), fake);
  assert.equal(run(['restore', join(t, 'ans.txt'), '--key', join(t, 's.key.json')]).stdout, 'Dr. Maria Thibodeaux at Egret Energy LLC sent the memo.\n');
});

test('redact writes no key; stream scrubs line by line', () => {
  const r = run(['scrub', '-', '--redact'], 'Dr. Maria Thibodeaux called Remy Guidry.\n');
  assert.equal(r.stdout.trim(), 'Dr. [PERSON] called [PERSON].');
  const s = run(['scrub', '-', '--stream', '--key', join(t, 'st.key.json')], 'login maria@egret.example\nlogout maria@egret.example\n');
  assert.equal(s.stdout, 'login [EMAIL_1]\nlogout [EMAIL_1]\n');
});

test('scan reports where, never what, and fails on findings', () => {
  mkdirSync(join(t, 'repo/fixtures'), { recursive: true });
  writeFileSync(join(t, 'repo/fixtures/users.json'), '{"name": "Maria Thibodeaux", "ssn": "123-45-6789"}\n');
  writeFileSync(join(t, 'repo/clean.md'), 'Nothing personal here.\n');
  const r = run(['scan', join(t, 'repo'), '--sarif', join(t, 'out.sarif')]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /users\.json:1:\d+\s+PERSON/);
  assert.ok(!/Thibodeaux|123-45-6789/.test(r.stdout + readFileSync(join(t, 'out.sarif'), 'utf8')));
  assert.equal(run(['scan', join(t, 'repo/clean.md')]).status, 0);
});

test('table: k-anonymity from the command line, with a report', () => {
  const rows = Array.from({ length: 12 }, (_, i) => `P${i} Person${i},${30 + i},7030${i % 3},${i % 2 ? 'Welder' : 'Fitter'},${20 + i}`);
  writeFileSync(join(t, 'd.csv'), 'Name,Age,ZIP,Occupation,Wage\n' + rows.join('\n') + '\n');
  const r = run(['table', join(t, 'd.csv'), '--k', '3', '--direct', 'Name', '--out', join(t, 'd2.csv'), '--report', join(t, 'rep.json')]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(JSON.parse(readFileSync(join(t, 'rep.json'), 'utf8')).achievedK >= 3);
  assert.ok(!readFileSync(join(t, 'd2.csv'), 'utf8').includes('Person'));
});

test('scrub --model: a piece the model failed on writes nothing unless --allow-partial', async () => {
  const { createServer } = await import('node:http');
  const { execFile } = await import('node:child_process');
  const ollama = createServer((req, res) => { req.resume(); res.writeHead(500).end('{"error":"boom"}'); });
  const port = await new Promise((ok) => ollama.listen(0, '127.0.0.1', () => ok(ollama.address().port)));
  const go = (extra) => new Promise((ok) => execFile('node', [cli, 'scrub', join(t, 'm.txt'), '--model', 'x', '--ollama', `http://127.0.0.1:${port}`, ...extra],
    { env: { ...process.env, HOME: t } }, (e, stdout, stderr) => ok({ status: e ? e.code : 0, stdout, stderr })));
  writeFileSync(join(t, 'm.txt'), 'Zephyrine signed for Okonkwo.\n');
  try {
    const out = join(t, 'm.out.txt');
    const r = await go(['--out', out]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /1 piece/);
    assert.ok(!existsSync(out), 'nothing written');
    const ok = await go(['--out', out, '--allow-partial']);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stderr, /1 piece/);
    assert.ok(existsSync(out));
  } finally { ollama.close(); }
});
