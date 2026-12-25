// Feedback: the note is scrubbed, diagnostics are flat and short, and nothing is built from bad input.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { feedbackReport } from '../src/feedback.js';
import { scrub } from '../src/node.js';

test('the note is scrubbed and diagnostics keep only short flat values', () => {
  const r = feedbackReport({ surface: 'cli', version: '0.2.0', kind: 'missed', message: 'Maria Thibodeaux at 337-555-0142 was missed', diag: { a: 1, nested: { x: 1 }, s: 'x'.repeat(500) } }, (t) => scrub(t).text);
  assert.doesNotMatch(JSON.stringify(r), /Thibodeaux|555-0142/);
  assert.deepEqual(Object.keys(r.diag), ['a', 's']); assert.equal(r.diag.s.length, 120);
  assert.throws(() => feedbackReport({ surface: 'cli', version: '1', kind: 'nope', message: 'x' }, (t) => t));
  assert.throws(() => feedbackReport({ surface: 'cli', version: '1', kind: 'bug', message: '  ' }, (t) => t));
});

test('the CLI sends the report it showed, and nothing without --yes when not on a terminal', async () => {
  const got = [];
  const srv = createServer(async (req, res) => { const c = []; for await (const x of req) c.push(x); got.push(JSON.parse(Buffer.concat(c))); res.end('{}'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const run = (args) => new Promise((r) => { const p = spawn('node', [fileURLToPath(new URL('../bin/agent-obf.js', import.meta.url)), 'feedback', ...args], { env: { ...process.env, AGENT_OBF_FEEDBACK_URL: `http://127.0.0.1:${srv.address().port}/` }, stdio: ['ignore', 'pipe', 'pipe'] }); p.on('close', r); });
  assert.equal(await run(['Dr. Maria Thibodeaux was missed', '--kind', 'missed']), 1);
  assert.equal(got.length, 0);
  assert.equal(await run(['Dr. Maria Thibodeaux was missed', '--kind', 'missed', '--yes', '--no-diag']), 0);
  srv.close();
  assert.equal(got.length, 1); assert.equal(got[0].kind, 'missed'); assert.equal(got[0].diag, undefined);
  assert.doesNotMatch(got[0].message, /Thibodeaux/);
});
