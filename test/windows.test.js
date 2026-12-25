// The folder guard and the model daemon cannot work on Windows itself: both say so, and the guard lets nothing through.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const skip = process.platform !== 'win32' && 'Windows only';
test('Windows: the hook refuses every call and names WSL', { skip }, () => {
  const hook = fileURLToPath(new URL('../bin/agent-obf-hook.js', import.meta.url));
  const out = JSON.parse(execFileSync('node', [hook], { input: JSON.stringify({ session_id: 's', cwd: process.cwd(), tool_name: 'Read', tool_input: { file_path: 'C:\\work\\memo.txt' } }) })).hookSpecificOutput;
  assert.equal(out.permissionDecision, 'deny');
  assert.match(out.permissionDecisionReason, /WSL/);
});
test('Windows: no daemon, and a detector call does not look for one', { skip }, async () => {
  const { serveDaemon, findWith } = await import('../src/detect/daemon.js');
  await assert.rejects(serveDaemon(), /does not run on Windows/);
  await assert.rejects(findWith(['no-such-detector'], 'x', { start: true }), /unknown model detector/);
});
