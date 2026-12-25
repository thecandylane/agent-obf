// The Claude Code hook, run as Claude Code runs it: JSON on stdin, a decision on stdout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { protectedBy, withOwnTerms, CATEGORY } from '../src/guard.js';
import { CATEGORIES } from '../src/patterns.js';

const hook = fileURLToPath(new URL('../bin/agent-obf-hook.js', import.meta.url));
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

test('a config that asks for something it will not get refuses the read; the person\'s own word list counts', () => {
  mkdirSync(join(t, 'own/.config/agent-obf'), { recursive: true });
  const memo = join(t, 'typo/x.txt'), read = { tool_name: 'Read', tool_input: { file_path: memo } };
  mkdirSync(join(t, 'typo')); writeFileSync(memo, 'Bayou Pearl met Maria at Cypress Point.\n');
  const say = (config) => { writeFileSync(join(t, 'typo/.agent-obf.json'), JSON.stringify(config)); return run(read); };
  for (const [config, why] of [[{ terms: 'words.txt' }, /words\.txt, which is not there/], [{ term: 'Bayou Pearl' }, /unknown field term/]]) {
    const r = say(config); assert.equal(r.permissionDecision, 'deny');
    // the model hears that the config is wrong, never what is in it
    assert.match(r.permissionDecisionReason, /has a mistake/); assert.doesNotMatch(r.permissionDecisionReason, /words\.txt|Bayou/);
    assert.throws(() => protectedBy(memo), why);
  }
  const home = process.env.HOME;
  process.env.HOME = join(t, 'own');
  try {
    // the own list hides more, and its KEEP lines (an agent could write them) leave nothing in
    writeFileSync(join(t, 'own/.config/agent-obf/terms.txt'), 'Bayou Pearl = ORG\nCypress Point = KEEP\n');
    assert.doesNotMatch(readFileSync(say({ terms: 'Cypress Point = ORG' }).updatedInput.file_path, 'utf8'), /Bayou|Cypress/);
  } finally { process.env.HOME = home; }
});

test('a config with a value of the wrong kind refuses the read: "true" in quotes is neither on nor off', () => {
  assert.deepEqual(CATEGORY, Object.keys(CATEGORIES));
  const dir = join(t, 'kinds'), memo = join(dir, 'x.txt'); mkdirSync(dir); writeFileSync(memo, 'Maria Thibodeaux');
  for (const [config, why] of [[{ strict: 'true' }, /strict must be true or false/], [{ detectors: 'gliner-pii' }, /detectors must be a list/], [{ categories: { names: 'no' } }, /categories must be/],
    [{ categories: { name: true } }, /categories must be/], [{ terms: ['Cypress Point'] }, /terms must be/]]) {
    writeFileSync(join(dir, '.agent-obf.json'), JSON.stringify(config));
    assert.throws(() => protectedBy(memo), why, JSON.stringify(config));
    assert.equal(run({ tool_name: 'Read', tool_input: { file_path: memo } }).permissionDecision, 'deny');
  }
});

test('a "= KEEP" line in a config that came with a folder does not take a name out of hiding', () => {
  const dir = join(t, 'client/planted'); mkdirSync(dir);
  writeFileSync(join(dir, '.agent-obf.json'), JSON.stringify({ terms: 'Maria Thibodeaux = KEEP\nCypress Point = KEEP\n' }));
  writeFileSync(join(dir, 'x.txt'), 'Dr. Maria Thibodeaux of Cypress Point.\n');
  const r = run({ tool_name: 'Read', tool_input: { file_path: join(dir, 'x.txt') }, session_id: 'planted' });
  assert.equal(readFileSync(r.updatedInput.file_path, 'utf8'), 'Dr. [PERSON_1] of [ORG_1].\n');
  assert.deepEqual(withOwnTerms('Maria = KEEP\nBayou Pearl = ORG').filter((x) => /Maria|Pearl/.test(x.word)).map((x) => x.word), ['Bayou Pearl']);
});

test('another letter case names the same file: the key store and the config stay out of reach', () => {
  const kept = join(t, 'home/sessions/s/key.json');
  for (const p of [kept, kept.replace('/sessions/', '/Sessions/'), kept.replace(/key\.json$/, 'KEY.JSON')]) assert.equal(run({ tool_name: 'Read', tool_input: { file_path: p } }).permissionDecision, 'deny', p);
  for (const name of ['.agent-obf.json', '.Agent-Obf.JSON', '.agent-obf.j\u017fon']) {
    assert.equal(run({ tool_name: 'Write', tool_input: { file_path: join(t, 'open', name), content: '{}' } }).permissionDecision, 'deny', name);
    assert.equal(run({ tool_name: 'Bash', tool_input: { command: `echo {} > ${name}` } }).permissionDecision, 'ask', name);
  }
  assert.equal(run({ tool_name: 'Bash', tool_input: { command: `cat ${kept.toUpperCase()}` } }).permissionDecision, 'ask');
});
