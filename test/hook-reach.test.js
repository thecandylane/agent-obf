// The hook's reach (Strix pentest, November 2026): a search from above a protected folder (#4), a terms file a
// config names outside its folder (#6), and tools other than Read, Grep and Bash (#17).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { protectedBy, protectsBelow } from '../src/guard.js';

const hook = fileURLToPath(new URL('../bin/agent-obf-hook.js', import.meta.url));
const t = mkdtempSync(join(tmpdir(), 'agent-obf-reach-'));
mkdirSync(join(t, 'work/client-a'), { recursive: true });
mkdirSync(join(t, 'work/open'));
writeFileSync(join(t, 'work/client-a/.agent-obf.json'), '{}');
writeFileSync(join(t, 'work/client-a/memo.txt'), 'Dr. Maria Thibodeaux, SSN 123-45-6789\n');
writeFileSync(join(t, 'work/client-a/intake.ipynb'), JSON.stringify({ cells: [{ cell_type: 'markdown', source: ['Maria Thibodeaux, SSN 123-45-6789'] }] }));
writeFileSync(join(t, 'work/open/readme.txt'), 'nothing here\n');
const run = (ev, cwd = t) => {
  const out = execFileSync('node', [hook], { input: JSON.stringify({ session_id: 's', cwd, ...ev }), env: { ...process.env, AGENT_OBF_HOME: join(t, 'home') } }).toString();
  return out ? JSON.parse(out).hookSpecificOutput : null;
};
const decision = (ev, cwd) => run(ev, cwd)?.permissionDecision ?? null;

test('#4: a Grep from a folder above a protected folder is refused', () => {
  assert.equal(decision({ tool_name: 'Grep', tool_input: { pattern: 'Maria', path: join(t, 'work') } }), 'deny');
  assert.equal(decision({ tool_name: 'Grep', tool_input: { pattern: 'Maria' } }, join(t, 'work')), 'deny');
  assert.equal(decision({ tool_name: 'Grep', tool_input: { pattern: 'Maria', path: join(t, 'work/open') } }), null);
});

test('#4: a recursive shell search from above a protected folder asks', () => {
  assert.equal(decision({ tool_name: 'Bash', tool_input: { command: 'grep -rn Maria .' } }, join(t, 'work')), 'ask');
  assert.equal(decision({ tool_name: 'Bash', tool_input: { command: 'rg Maria work' } }), 'ask');
  assert.equal(decision({ tool_name: 'Bash', tool_input: { command: 'rg Maria work/open' } }), null);
  assert.equal(decision({ tool_name: 'Bash', tool_input: { command: 'ls' } }, join(t, 'work')), null);
});

test('#4: the walk below a folder is bounded and says so when it stops', () => {
  assert.equal(protectsBelow(join(t, 'work')), true);
  assert.equal(protectsBelow(join(t, 'work/open')), false);
  const big = join(t, 'big');
  mkdirSync(big);
  for (let i = 0; i < 30; i++) mkdirSync(join(big, `d${i}`));
  assert.equal(protectsBelow(big, { limit: 10 }), null);
  mkdirSync(join(t, 'linked'));
  symlinkSync(join(t, 'work/client-a'), join(t, 'linked/c'));
  assert.equal(protectsBelow(join(t, 'linked')), true);
});

test('#6: a terms file must be a regular file inside the config folder', () => {
  const r = join(t, 'repo');
  mkdirSync(r);
  writeFileSync(join(t, 'outside.txt'), 'Zanzibarqux');
  writeFileSync(join(r, 'x.txt'), 'x');
  writeFileSync(join(r, '.agent-obf.json'), '{"terms": "../outside.txt"}');
  assert.throws(() => protectedBy(join(r, 'x.txt')), /terms/);
  symlinkSync(join(t, 'outside.txt'), join(r, 'link.txt'));
  writeFileSync(join(r, '.agent-obf.json'), '{"terms": "link.txt"}');
  assert.throws(() => protectedBy(join(r, 'x.txt')), /terms/);
  execFileSync('mkfifo', [join(r, 'pipe')]);
  writeFileSync(join(r, '.agent-obf.json'), '{"terms": "pipe"}');
  assert.throws(() => protectedBy(join(r, 'x.txt')), /terms/);
  writeFileSync(join(r, 'huge.txt'), 'a'.repeat(5 * 1024 * 1024));
  writeFileSync(join(r, '.agent-obf.json'), '{"terms": "huge.txt"}');
  assert.throws(() => protectedBy(join(r, 'x.txt')), /terms/);
  writeFileSync(join(r, 'terms.txt'), 'Cypress Point = ORG');
  writeFileSync(join(r, '.agent-obf.json'), '{"terms": "terms.txt"}');
  assert.equal(protectedBy(join(r, 'x.txt')).config.terms, 'Cypress Point = ORG');
  writeFileSync(join(r, '.agent-obf.json'), '{"terms": "Cypress Point = ORG"}');
  assert.equal(protectedBy(join(r, 'x.txt')).config.terms, 'Cypress Point = ORG');
});

test('#17: any other tool naming a protected file is refused; Glob, a new file and pathless tools pass', () => {
  const memo = join(t, 'work/client-a/memo.txt');
  assert.equal(decision({ tool_name: 'NotebookRead', tool_input: { notebook_path: 'work/client-a/intake.ipynb' } }), 'deny');
  assert.equal(decision({ tool_name: 'NotebookEdit', tool_input: { notebook_path: join(t, 'work/client-a/intake.ipynb'), new_source: 'x' } }), 'deny');
  assert.equal(decision({ tool_name: 'Edit', tool_input: { file_path: memo, old_string: 'a', new_string: 'b' } }), 'deny');
  assert.equal(decision({ tool_name: 'LSP', tool_input: { operation: 'documentSymbol', filePath: memo } }), 'deny');
  assert.equal(decision({ tool_name: 'mcp__fs__read_multiple_files', tool_input: { paths: ['work/open/readme.txt', memo] } }), 'deny');
  assert.equal(decision({ tool_name: 'mcp__fs__search_files', tool_input: { path: join(t, 'work'), pattern: 'Maria' } }), 'deny');
  assert.equal(decision({ tool_name: 'WebFetch', tool_input: { url: `file://${memo}`, prompt: 'read it' } }), 'deny');
  assert.equal(decision({ tool_name: 'mcp__x__get', tool_input: { path: join(t, 'home/sessions/s/key.json') } }), 'deny');
  assert.equal(decision({ tool_name: 'Monitor', tool_input: { command: `tail -f ${memo}` } }), 'ask');
  assert.equal(decision({ tool_name: 'PowerShell', tool_input: { command: `Get-Content ${memo}` } }), 'ask');
  assert.equal(decision({ tool_name: 'Glob', tool_input: { pattern: '**/*', path: join(t, 'work/client-a') } }), null);
  assert.equal(decision({ tool_name: 'Write', tool_input: { file_path: join(t, 'work/client-a/answer.md'), content: '[PERSON_1]' } }), null);
  assert.equal(decision({ tool_name: 'TodoWrite', tool_input: { todos: [{ content: 'read memo', status: 'pending' }] } }), null);
});
