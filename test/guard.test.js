// The Claude Code hook, run as Claude Code runs it: JSON on stdin, a decision on stdout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const hook = new URL('../bin/agent-obf-hook.js', import.meta.url).pathname;
const t = mkdtempSync(join(tmpdir(), 'agent-obf-guard-'));
mkdirSync(join(t, 'client'));
writeFileSync(join(t, 'client/.agent-obf.json'), '{"terms": "Cypress Point = ORG"}');
writeFileSync(join(t, 'client/memo.txt'), 'Memo for Dr. Maria Thibodeaux at Cypress Point. Wire to acct 1234567890.\n');
writeFileSync(join(t, 'client/notes.md'), 'Maria wants the Cypress Point numbers.\n');
writeFileSync(join(t, 'open.txt'), 'Nothing to hide here, Maria.\n');
const run = (ev) => {
  const out = execFileSync('node', [hook], { input: JSON.stringify({ session_id: 's', cwd: t, ...ev }), env: { ...process.env, AGENT_OBF_HOME: join(t, 'home') } }).toString();
  return out ? JSON.parse(out).hookSpecificOutput : null;
};

test('a Read in a protected folder is rewritten to a scrubbed copy, consistent across files', () => {
  const a = run({ tool_name: 'Read', tool_input: { file_path: join(t, 'client/memo.txt'), offset: 1 } });
  assert.equal(a.permissionDecision, 'allow');
  assert.equal(a.updatedInput.offset, 1);
  assert.equal(readFileSync(a.updatedInput.file_path, 'utf8'), 'Memo for Dr. [PERSON_1] at [ORG_1]. Wire to acct [ACCOUNT_1].\n');
  assert.equal(statSync(a.updatedInput.file_path).mode & 0o777, 0o600);
  const b = run({ tool_name: 'Read', tool_input: { file_path: 'client/notes.md' } });
  assert.equal(readFileSync(b.updatedInput.file_path, 'utf8'), '[PERSON_1] wants the [ORG_1] numbers.\n');
  const key = JSON.parse(readFileSync(join(t, 'home/sessions/s/key.json'), 'utf8'));
  assert.equal(key.map.PERSON_1, 'Maria Thibodeaux');
});

test('outside a protected folder the hook says nothing; Grep inside is refused; Bash naming a file asks', () => {
  assert.equal(run({ tool_name: 'Read', tool_input: { file_path: join(t, 'open.txt') } }), null);
  assert.equal(run({ tool_name: 'Grep', tool_input: { pattern: 'Maria', path: join(t, 'client') } }).permissionDecision, 'deny');
  assert.equal(run({ tool_name: 'Bash', tool_input: { command: 'cat client/memo.txt' } }).permissionDecision, 'ask');
  assert.equal(run({ tool_name: 'Bash', tool_input: { command: 'ls' } }), null);
});

test('a broken config refuses the read instead of letting it through', () => {
  mkdirSync(join(t, 'bad'));
  writeFileSync(join(t, 'bad/.agent-obf.json'), '{oops');
  writeFileSync(join(t, 'bad/x.txt'), 'Maria Thibodeaux');
  assert.equal(run({ tool_name: 'Read', tool_input: { file_path: join(t, 'bad/x.txt') } }).permissionDecision, 'deny');
});
