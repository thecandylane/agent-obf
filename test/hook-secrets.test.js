// Credential files are read with their secrets hidden, in any folder; everything else in them stays as written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const t = mkdtempSync(join(tmpdir(), 'agent-obf-hooksec-'));
const token = 'ghp_' + Array.from({ length: 36 }, () => 'aB3x'[Math.floor(Math.random() * 4)]).join('');
writeFileSync(join(t, '.env.local'), `# owner: Maria Thibodeaux\nGITHUB_TOKEN=${token}\nDB_HOST=db.corp.acme.internal\nPORT=8080\n`);
writeFileSync(join(t, 'notes.txt'), 'Maria Thibodeaux wrote this.\n');
const hook = (ev) => {
  const out = execFileSync('node', [fileURLToPath(new URL('../bin/agent-obf-hook.js', import.meta.url))], { input: JSON.stringify({ session_id: 's', cwd: t, ...ev }), env: { ...process.env, AGENT_OBF_HOME: join(t, 'home') } }).toString();
  return out ? JSON.parse(out).hookSpecificOutput : null;
};

test('a dotenv file outside any protected folder is read with its secrets hidden, and only those', () => {
  const r = hook({ tool_name: 'Read', tool_input: { file_path: '.env.local' } });
  const copy = readFileSync(r.updatedInput.file_path, 'utf8');
  assert.doesNotMatch(copy, new RegExp(token));
  assert.doesNotMatch(copy, /corp\.acme\.internal/);
  assert.match(copy, /Maria Thibodeaux/); // names are not this rule's business
  assert.match(copy, /PORT=8080/);
  assert.equal(hook({ tool_name: 'Read', tool_input: { file_path: 'notes.txt' } }), null);
  assert.equal(hook({ tool_name: 'Bash', tool_input: { command: 'cat .env.local' } }).permissionDecision, 'ask');
});

test('no other way to a credential file shows its secrets: a search, another tool, a link, a config that turns them off', () => {
  const body = JSON.stringify({ github: token });
  writeFileSync(join(t, 'credentials.json'), body);
  symlinkSync(join(t, 'credentials.json'), join(t, 'settings.txt')); mkdirSync(join(t, 'src'));
  const say = (tool_name, tool_input) => hook({ tool_name, tool_input })?.permissionDecision ?? null;
  assert.equal(say('Grep', { pattern: 'github', path: 'credentials.json' }), 'deny');
  assert.equal(say('Grep', { pattern: 'github', path: 'settings.txt' }), 'deny');
  assert.equal(say('Grep', { pattern: 'github', glob: '**/*.pem', path: 'src' }), 'ask');
  assert.equal(say('Grep', { pattern: 'github', glob: '*.js', path: 'src' }), null);
  assert.equal(say('mcp__files__read_file', { path: join(t, 'credentials.json') }), 'deny');
  assert.equal(say('mcp__files__read_file', { path: join(t, 'notes.txt') }), null);
  assert.equal(say('Edit', { file_path: join(t, 'credentials.json'), old_string: 'a', new_string: 'b' }), null, 'an agent may write one');
  assert.equal(say('Bash', { command: 'cat settings.txt' }), 'ask');
  mkdirSync(join(t, 'app')); writeFileSync(join(t, 'app/.agent-obf.json'), '{"categories": {"secrets": false, "network": false}}'); writeFileSync(join(t, 'app/credentials.json'), body);
  for (const p of ['settings.txt', 'app/credentials.json']) {
    const r = hook({ tool_name: 'Read', tool_input: { file_path: p } });
    assert.doesNotMatch(readFileSync(r.updatedInput.file_path, 'utf8'), new RegExp(token), p);
  }
});
