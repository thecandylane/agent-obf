// Credential files are read with their secrets hidden, in any folder; everything else in them stays as written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const t = mkdtempSync(join(tmpdir(), 'agent-obf-hooksec-'));
const token = 'ghp_' + Array.from({ length: 36 }, () => 'aB3x'[Math.floor(Math.random() * 4)]).join('');
writeFileSync(join(t, '.env.local'), `# owner: Maria Thibodeaux\nGITHUB_TOKEN=${token}\nDB_HOST=db.corp.acme.internal\nPORT=8080\n`);
writeFileSync(join(t, 'notes.txt'), 'Maria Thibodeaux wrote this.\n');
const hook = (ev) => {
  const out = execFileSync('node', [new URL('../bin/agent-obf-hook.js', import.meta.url).pathname], { input: JSON.stringify({ session_id: 's', cwd: t, ...ev }), env: { ...process.env, AGENT_OBF_HOME: join(t, 'home') } }).toString();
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
