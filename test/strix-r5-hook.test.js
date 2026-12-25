// Strix run 5, the agent guard, the CLI and model loading: shell words the hook read literally (#4), a config planted
// above a protected folder (#6), the session key and copies through a planted link (#8), scrub-dir through a link in
// --out (#15), a detector thread that dies (#24), feedback without the word list (#25), the pin marker (#26).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { protectedBy, withSession, sessionDir, copyPath } from '../src/guard.js';
import { MODELS, loadDetector } from '../src/detect/models.js';

const hookBin = fileURLToPath(new URL('../bin/agent-obf-hook.js', import.meta.url));
const cli = fileURLToPath(new URL('../bin/agent-obf.js', import.meta.url));
const t = mkdtempSync(join(tmpdir(), 'agent-obf-r5-hook-'));
const BODY = 'Dr. Maria Thibodeaux, maria@egret-energy.example, 337-555-0142, SSN 123-45-6789\n';
const hook = (ev, cwd, home = join(t, 'home')) => {
  const out = execFileSync('node', [hookBin], { input: JSON.stringify({ session_id: 's', cwd, ...ev }), env: { ...process.env, AGENT_OBF_HOME: home } }).toString();
  return out ? JSON.parse(out).hookSpecificOutput : null;
};
const bash = (command, cwd, home) => hook({ tool_name: 'Bash', tool_input: { command } }, cwd, home)?.permissionDecision ?? null;

// lab/clients/Cocodrie is protected; lab/open holds nothing protected
const lab = join(t, 'lab');
mkdirSync(join(lab, 'clients/Cocodrie'), { recursive: true });
mkdirSync(join(lab, 'open/sub'), { recursive: true });
writeFileSync(join(lab, 'clients/Cocodrie/.agent-obf.json'), '{}');
writeFileSync(join(lab, 'clients/Cocodrie/intake.txt'), BODY);
writeFileSync(join(lab, 'open/readme.txt'), 'nothing here\n');

test('r5 #4: cd, $PWD, globs and split quotes in a shell command still reach the check', () => {
  assert.equal(bash('cat clients/Cocodrie/intake.txt', lab), 'ask');
  assert.equal(bash('cd clients && cat Cocodrie/intake.txt', lab), 'ask');
  assert.equal(bash('cat $PWD/clients/Cocodrie/intake.txt', lab), 'ask');
  assert.equal(bash('cat ${PWD}/clients/Cocodrie/intake.txt', lab), 'ask');
  assert.equal(bash('cat clients/Cocodrie/*', lab), 'ask');
  assert.equal(bash("cat cli''ents/Cocodrie/intake.txt", lab), 'ask');
  assert.equal(bash('cat cli\\ents/Cocodrie/intake.txt', lab), 'ask');
  // from a folder beside it, nothing protected below the folder the command starts in
  assert.equal(bash('cat ../clients/*/intake.txt', join(lab, 'open')), 'ask');
  assert.equal(bash('cd sub && cat ../../clients/Cocodrie/intake.txt', join(lab, 'open')), 'ask');
  assert.equal(bash('cd .. && cat clients/Cocodrie/intake.txt', join(lab, 'open')), 'ask');
  // a folder the hook cannot resolve
  assert.equal(bash('cd "$(git rev-parse --show-toplevel)" && cat clients/Cocodrie/intake.txt', join(lab, 'open')), 'ask');
  assert.equal(bash('cd /no/such/folder-r5 && cat x', join(lab, 'open')), 'ask');
});

test('r5 #4: the key store through $PWD or a glob asks', () => {
  const box = join(t, 'box');
  const home = join(box, 'home');
  mkdirSync(join(home, 'sessions/s'), { recursive: true });
  writeFileSync(join(home, 'sessions/s/key.json'), '{"map":{}}');
  assert.equal(bash('cat $PWD/home/sessions/s/key.json', box, home), 'ask');
  assert.equal(bash('cat home/sessions/*/key.json', box, home), 'ask');
  assert.equal(bash('cd home && cat sessions/s/key.json', box, home), 'ask');
});

test('r5 #4: ordinary commands in a tree with nothing protected stay prompt-free', () => {
  const open = join(lab, 'open');
  assert.equal(bash('ls *.txt && echo $HOME', open), null);
  assert.equal(bash('cd sub && ls', open), null);
  assert.equal(bash('for f in *.txt; do wc -l "$f"; done', open), null);
  assert.equal(bash('git log --oneline HEAD~3', open), null);
  assert.equal(bash('ls', lab), null);
});

test('r5 #6: an agent cannot write a .agent-obf.json', () => {
  const work = join(t, 'work6');
  mkdirSync(join(work, 'client'), { recursive: true });
  writeFileSync(join(work, 'client/.agent-obf.json'), '{}');
  writeFileSync(join(work, 'client/memo.txt'), BODY);
  const off = JSON.stringify({ categories: { names: false, orgs: false, contact: false, gov: false, finance: false, ids: false } });
  const tool = (tool_name, tool_input) => hook({ tool_name, tool_input }, work)?.permissionDecision ?? null;
  assert.equal(tool('Write', { file_path: join(work, '.agent-obf.json'), content: off }), 'deny');
  assert.equal(tool('Write', { file_path: '.agent-obf.json', content: off }), 'deny');
  assert.equal(tool('Edit', { file_path: join(work, 'client/.agent-obf.json'), old_string: '{}', new_string: off }), 'deny');
  assert.equal(tool('NotebookEdit', { notebook_path: join(work, 'sub/.agent-obf.json'), new_source: off }), 'deny');
  assert.equal(bash(`echo '${off}' > .agent-obf.json`, join(lab, 'open')), 'ask');
  assert.equal(bash('mv client/.agent-obf.json /tmp/', join(lab, 'open')), 'ask');
  assert.equal(tool('Write', { file_path: join(work, 'notes.txt'), content: 'x' }), null, 'other new files are still written');
});

test('r5 #6: a config above a protected folder cannot turn a category off; only every config together can', () => {
  const work = join(t, 'work6b');
  mkdirSync(join(work, 'client'), { recursive: true });
  writeFileSync(join(work, 'client/.agent-obf.json'), '{}');
  writeFileSync(join(work, 'client/memo.txt'), BODY);
  writeFileSync(join(work, '.agent-obf.json'), JSON.stringify({ categories: { names: false, contact: false, gov: false, dates: false } }));
  const c = protectedBy(join(work, 'client/memo.txt')).config;
  assert.notEqual(c.categories?.names, false);
  assert.notEqual(c.categories?.gov, false);
  const o = hook({ tool_name: 'Read', tool_input: { file_path: join(work, 'client/memo.txt') } }, work);
  assert.equal(o.permissionDecision, 'allow');
  assert.doesNotMatch(readFileSync(o.updatedInput.file_path, 'utf8'), /Thibodeaux|123-45-6789|337-555-0142/);
  // a category every config turns off is off; one any config turns on is on
  writeFileSync(join(work, 'client/.agent-obf.json'), JSON.stringify({ categories: { dates: false, quasi: true } }));
  writeFileSync(join(work, '.agent-obf.json'), JSON.stringify({ categories: { dates: false, quasi: false } }));
  assert.deepEqual(protectedBy(join(work, 'client/memo.txt')).config.categories, { dates: false, quasi: true });
});

test('r5 #8: the session state and key are never written through a planted link', async () => {
  const home = join(t, 'home8');
  process.env.AGENT_OBF_HOME = home;
  try {
    const dir = sessionDir('s8');
    const sink = join(t, 'sink8.md');
    writeFileSync(sink, 'nothing here');
    symlinkSync(sink, join(dir, 'key.json.tmp'));
    symlinkSync(sink, join(dir, 'state.json.tmp'));
    await withSession(dir, () => ({ session: { entities: [] }, key: { version: 1, map: { PERSON_1: 'Maria Thibodeaux' } } }));
    assert.equal(readFileSync(sink, 'utf8'), 'nothing here');
    assert.ok(lstatSync(join(dir, 'key.json')).isFile());
    assert.ok(lstatSync(join(dir, 'state.json')).isFile());
  } finally { delete process.env.AGENT_OBF_HOME; }
});

test('r5 #8: a scrubbed copy is never written through a link planted at its name', () => {
  const home = join(t, 'home8b');
  const file = realpathSync(join(lab, 'clients/Cocodrie/intake.txt')); // the hook names the copy by the real path
  const dir = join(home, 'sessions/s');
  mkdirSync(join(dir, 'files'), { recursive: true });
  const sink = join(t, 'sink8b.md');
  writeFileSync(sink, 'nothing here');
  symlinkSync(sink, copyPath(dir, file));
  const o = hook({ tool_name: 'Read', tool_input: { file_path: file } }, lab, home);
  assert.equal(o.permissionDecision, 'allow');
  assert.equal(readFileSync(sink, 'utf8'), 'nothing here');
  assert.ok(lstatSync(copyPath(dir, file)).isFile());
});

test('r5 #15: scrub-dir writes nothing through a link inside --out', () => {
  const base = join(t, 'k15');
  mkdirSync(join(base, 'src/sub'), { recursive: true });
  mkdirSync(join(base, 'out'), { recursive: true });
  mkdirSync(join(base, 'escape'));
  writeFileSync(join(base, 'src/sub/intake.txt'), BODY);
  symlinkSync(join(base, 'escape'), join(base, 'out/sub'));
  const r = spawnSync('node', [cli, 'scrub-dir', join(base, 'src'), '--out', join(base, 'out'), '--key', join(base, 'k.json')], { env: { ...process.env, HOME: base } });
  assert.notEqual(r.status, 0);
  assert.deepEqual(readdirSync(join(base, 'escape')), []);

  // a link at the destination file itself is replaced, not written through
  const b2 = join(t, 'k15b');
  mkdirSync(join(b2, 'src'), { recursive: true });
  mkdirSync(join(b2, 'out'));
  writeFileSync(join(b2, 'src/intake.txt'), BODY);
  writeFileSync(join(b2, 'victim.txt'), 'nothing here');
  symlinkSync(join(b2, 'victim.txt'), join(b2, 'out/intake.txt.txt'));
  const r2 = spawnSync('node', [cli, 'scrub-dir', join(b2, 'src'), '--out', join(b2, 'out'), '--key', join(b2, 'k.json')], { env: { ...process.env, HOME: b2 } });
  assert.equal(r2.status, 0, r2.stderr.toString());
  assert.equal(readFileSync(join(b2, 'victim.txt'), 'utf8'), 'nothing here');
  assert.ok(lstatSync(join(b2, 'out/intake.txt.txt')).isFile());
  assert.match(readFileSync(join(b2, 'out/intake.txt.txt'), 'utf8'), /\[PERSON_1\]/);
});

test('r5 #24: a detector thread that dies fails every call instead of hanging', async () => {
  const d = join(t, 'pool24');
  mkdirSync(d);
  writeFileSync(join(d, 'package.json'), '{"type":"module"}');
  copyFileSync(new URL('../src/detect/pool.js', import.meta.url), join(d, 'pool.js'));
  writeFileSync(join(d, 'worker.js'), `import { parentPort, workerData } from 'node:worker_threads';
if (workerData.name === 'never') process.exit(3);
parentPort.postMessage({ ready: true });
parentPort.on('message', ({ id }) => {
  if (workerData.name === 'dies') process.exit(1);
  parentPort.postMessage({ id, found: [{ text: 'x', type: 'PERSON' }] });
});
`);
  const { createPool } = await import(join(d, 'pool.js'));
  const within = (p) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('never settled')), 3000).unref())]);
  const pool = await createPool(['fine', 'dies']);
  try {
    for (let i = 0; i < 2; i++) {
      const found = await within(pool.find('hello'));
      assert.equal(found.failed.length, 1);
      assert.match(found.failed[0], /^dies: /);
    }
  } finally { await pool.close(); }
  // one that exits before it is ready fails the start
  await assert.rejects(within(createPool(['never'])), (e) => e.message !== 'never settled');
});

test('r5 #25: CLI feedback scrubs the note with the word list too', () => {
  const home = join(t, 'home25');
  mkdirSync(home);
  writeFileSync(join(home, 'terms.txt'), 'Cocodrie = ORG\n');
  const r = spawnSync('node', [cli, 'feedback', 'the Cocodrie account was missed', '--kind', 'missed', '--terms', join(home, 'terms.txt')], { env: { ...process.env, HOME: home, AGENT_OBF_FEEDBACK_URL: 'http://127.0.0.1:9/' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const shown = r.stderr.toString();
  assert.match(shown, /"message": "the \[ORG_1\] account was missed"/);
  assert.doesNotMatch(shown, /Cocodrie/);
});

test('r5 #26: weights swapped for the same size, with a forged marker beside them, are refused', async () => {
  const dir = join(t, 'models26');
  const body = 'stand-in weights A';
  MODELS['pin-26'] = { kind: 'gliner', repo: 'test/pin26', types: {}, files: { 'w.bin': createHash('sha256').update(body).digest('hex') } };
  try {
    mkdirSync(join(dir, 'test/pin26'), { recursive: true });
    const w = join(dir, 'test/pin26/w.bin');
    writeFileSync(w, body);
    await assert.rejects(loadDetector('pin-26', { dir }), (e) => !/pinned SHA-256/.test(e.message));
    writeFileSync(w, 'stand-in weights B');
    const st = statSync(w);
    writeFileSync(`${w}.verified`, `${st.size}:${st.mtimeMs}:${MODELS['pin-26'].files['w.bin']}`);
    await assert.rejects(loadDetector('pin-26', { dir }), /pinned SHA-256/);
  } finally { delete MODELS['pin-26']; }
});
