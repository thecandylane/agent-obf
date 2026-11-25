// The daemon's protocol with a stand-in pool (the real models are not in CI): one load, many answers, a private socket.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('daemon: loads a detector set once, answers many times, socket only for this user', async () => {
  process.env.AGENT_OBF_HOME = mkdtempSync(join(tmpdir(), 'agent-obf-daemon-'));
  const { serveDaemon, findWith, socketPath } = await import('../src/detect/daemon.js');
  let loads = 0;
  const pool = async (names) => { loads++; return { find: async (text) => Object.assign([{ start: text.indexOf('Remy'), end: text.indexOf('Remy') + 4, type: 'PERSON', source: names.join('+') }], { failed: [] }) }; };
  const server = await serveDaemon({ pool, idleMinutes: 1 });
  await assert.rejects(serveDaemon({ pool }), /already running/, 'a second daemon leaves the first alone');
  assert.equal(statSync(socketPath()).mode & 0o777, 0o600);
  assert.equal(statSync(socketPath().replace(/\/daemon\.sock$/, '')).mode & 0o777, 0o700);
  const a = await findWith(['gliner-pii'], 'ask Remy');
  const b = await findWith(['gliner-pii'], 'Remy again');
  assert.deepEqual([a[0].start, b[0].start], [4, 0]);
  assert.deepEqual(a.failed, []);
  assert.equal(loads, 1, 'the models load once');
  await findWith(['gliner-pii', 'privacy-filter'], 'Remy');
  assert.equal(loads, 2, 'another detector set is its own pool');
  server.close();
});

test('a long home folder moves the socket somewhere short and private', async () => {
  const { socketPath } = await import('../src/detect/daemon.js');
  const old = process.env.AGENT_OBF_HOME;
  process.env.AGENT_OBF_HOME = '/x'.repeat(60);
  assert.ok(socketPath().length <= 104, socketPath());
  assert.match(socketPath(), /agent-obf-\w+\/daemon\.sock$/);
  process.env.AGENT_OBF_HOME = old;
});

test('no daemon: a folder left open (0755) does not stop the fallback', async () => {
  const { chmodSync, mkdtempSync: mk } = await import('node:fs');
  const { findWith } = await import('../src/detect/daemon.js');
  const old = process.env.AGENT_OBF_HOME;
  process.env.AGENT_OBF_HOME = mk(join(tmpdir(), 'agent-obf-open-'));
  chmodSync(process.env.AGENT_OBF_HOME, 0o755);
  await assert.rejects(findWith(['no-such-detector'], 'x'), /unknown model detector/, 'it fell through to loading the models here');
  process.env.AGENT_OBF_HOME = old;
});
