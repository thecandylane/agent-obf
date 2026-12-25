// The CLI's modes, run as a user runs them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zip } from '../src/docx-write.js';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, linkSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/agent-obf.js', import.meta.url));
const t = mkdtempSync(join(tmpdir(), 'agent-obf-cli-'));
const run = (args, input) => spawnSync('node', [cli, ...args], { input, encoding: 'utf8', env: { ...process.env, HOME: t } });

test('scrub-dir: one key across a folder; surrogates restore', () => {
  mkdirSync(join(t, 'in/sub'), { recursive: true });
  writeFileSync(join(t, 'in/a.txt'), 'Dr. Maria Thibodeaux at Egret Energy LLC sent the memo.\n');
  writeFileSync(join(t, 'in/sub/b.md'), 'Maria wants the Egret numbers.\n');
  assert.equal(run(['scrub-dir', join(t, 'in'), '--out', join(t, 'out')]).status, 0);
  assert.equal(readFileSync(join(t, 'out/sub/b.md.txt'), 'utf8'), '[PERSON_1] wants the [ORG_1] numbers.\n');
  if (process.platform !== 'win32') assert.equal(statSync(join(t, 'out.key.json')).mode & 0o777, 0o600);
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

test('an option a command would ignore is refused, and so is a second file, a missing word list, a typo', () => {
  const memo = join(t, 'opts.txt'); writeFileSync(memo, 'Dr. Maria Thibodeaux called.\n');
  const no = (args, why) => { const r = run(args); assert.equal(r.status, 1, args.join(' ')); assert.match(r.stderr, why); assert.equal(r.stdout, ''); };
  no(['scrub', memo, '--trems', 'x.txt'], /unknown option: --trems/);
  no(['scan', memo, '--detectors', 'gliner-pii'], /scan does not take --detectors/);
  no(['scrub', memo, '--key'], /--key needs a value/);
  no(['scrub', memo, '--out', '--force'], /--out needs a value/);
  no(['scrub', memo, join(t, 'second.txt')], /nothing was done with .*second\.txt/);
  no(['scrub', memo, '--terms', join(t, 'none.txt')], /no such file: .*none\.txt/);
  no(['scan', memo, '--terms', join(t, 'none.txt')], /no such file: .*none\.txt/);
  no(['scrub', memo, '--off', 'nmaes'], /unknown category: nmaes/);
  no(['scrub', memo, '--out', memo], /is .*opts\.txt itself/);
  no(['scrub', memo, '--redact', '--key', join(t, 'x.json')], /--key does nothing with --redact/);
  no(['scrub', memo, '--out', join(t, 'opts.docx')], /--out is text/);
  no(['scrub', memo, '--stream', '--key', join(t, 'x.json')], /reads what is piped in/);
  no(['scrub', t], /is a folder/);
  assert.ok(!existsSync(`${memo}.key.json`)); assert.match(readFileSync(memo, 'utf8'), /Thibodeaux/);
  // --off and --keep count in a folder and a scan too
  assert.equal(run(['scan', memo, '--keep', 'Maria Thibodeaux']).status, 0);
});

test('no output writes over the original, the key or another output, and no key goes into the folder that is sent', () => {
  const d = mkdtempSync(join(t, 'over-')), at = (n) => join(d, n);
  const memo = 'Dr. Maria Thibodeaux called.\n', csv = 'Name,Score\nMaria Thibodeaux,1\nCarl Hebert,2\n';
  const no = (args, why) => { const r = run(args); assert.equal(r.status, 1, args.join(' ')); assert.match(r.stderr, why); };
  writeFileSync(at('memo.txt'), memo); linkSync(at('memo.txt'), at('second name.txt')); writeFileSync(at('d.csv'), csv);
  mkdirSync(at('src')); writeFileSync(at('src/a.txt'), memo); mkdirSync(at('safe'));
  no(['scrub', at('memo.txt'), '--redact', '--out', at('second name.txt')], /itself/);
  no(['scrub', at('memo.txt'), '--out', at('x.txt'), '--key', at('x.txt')], /itself/);
  no(['scan', at('d.csv'), at('memo.txt'), '--sarif', at('memo.txt')], /itself/);
  no(['table', at('d.csv'), '--k', '1', '--out', at('d.out.csv'), '--report', at('d.csv')], /itself/);
  no(['scrub-dir', at('src'), '--out', at('safe'), '--jsonl', at('src/a.txt')], /--jsonl must be outside/);
  no(['scrub-dir', at('src'), '--out', at('safe'), '--key', at('safe/key.json')], /--key must be outside --out/);
  assert.equal(run(['scrub', at('memo.txt'), '--out', at('m.safe.txt'), '--key', at('k.json')]).status, 0);
  no(['restore', at('m.safe.txt'), '--key', at('k.json'), '--out', at('k.json')], /itself/);
  assert.equal(readFileSync(at('memo.txt'), 'utf8') + readFileSync(at('src/a.txt'), 'utf8') + readFileSync(at('d.csv'), 'utf8'), memo + memo + csv);
  assert.equal(run(['restore', at('m.safe.txt'), '--key', at('k.json')]).stdout, memo);
});

test('a word list is never left out in silence: an empty value and an option given twice are errors', () => {
  const memo = join(t, 'words.txt'); writeFileSync(memo, 'Quorvex signed.\n');
  for (const [args, why] of [[['--terms', ''], /--terms needs a value/], [['--terms', 'a.list', '--terms', 'b.list'], /--terms is given twice/]]) {
    const r = run(['scrub', memo, ...args]); assert.equal(r.status, 1); assert.match(r.stderr, why); assert.equal(r.stdout, '');
  }
});

test('scrub --surrogates writes stand-ins, and its key brings the real values back', () => {
  const memo = 'Dr. Maria Thibodeaux of Egret Energy LLC called. Maria Thibodeaux will call again.\n';
  writeFileSync(join(t, 'sg.txt'), memo);
  const r = run(['scrub', join(t, 'sg.txt'), '--surrogates', '--out', join(t, 'sg.safe.txt'), '--key', join(t, 'sg.json')]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!/Thibodeaux|Egret|\[/.test(readFileSync(join(t, 'sg.safe.txt'), 'utf8')));
  assert.equal(run(['restore', join(t, 'sg.safe.txt'), '--key', join(t, 'sg.json')]).stdout, memo);
});

test('a key that is there is not replaced without --force', () => {
  const src = join(t, 'k-in'), key = join(t, 'k-out.key.json'); mkdirSync(src); writeFileSync(join(src, 'a.txt'), 'Dr. Maria Thibodeaux called.\n');
  writeFileSync(key, '{"old": 1}\n');
  for (const [args, input] of [[['scrub-dir', src, '--out', join(t, 'k-out')]], [['scrub', '-', '--stream', '--key', key], 'Hi.\n']]) {
    const r = run(args, input); assert.equal(r.status, 1); assert.match(r.stderr, /exists; pass --force/); assert.equal(readFileSync(key, 'utf8'), '{"old": 1}\n');
  }
  assert.ok(!existsSync(join(t, 'k-out')));
  assert.equal(run(['scrub-dir', src, '--out', join(t, 'k-out'), '--force']).status, 0);
  assert.ok(JSON.parse(readFileSync(key, 'utf8')).map.PERSON_1);
});

test('scrub-dir: file names are scrubbed, a name met late is hidden early, and nothing is passed over in silence', () => {
  const src = join(t, 'client'); mkdirSync(join(src, 'vendor/Maria Thibodeaux'), { recursive: true }); mkdirSync(join(src, 'node_modules'));
  writeFileSync(join(src, 'a.txt'), 'Bluebonnet is late again.\n'); // known as a company only from the last file
  writeFileSync(join(src, 'vendor/Maria Thibodeaux/W2 Maria Thibodeaux.txt'), 'Wages.\n');
  writeFileSync(join(src, 'vendor/Maria Thibodeaux/W2 Thibodeaux.txt'), 'Wages again.\n');
  writeFileSync(join(src, 'z.txt'), 'Bluebonnet Holdings LLC pays Dr. Maria Thibodeaux.\n');
  writeFileSync(join(src, 'scan.png'), 'x'); writeFileSync(join(src, 'old.key.json'), '{}'); writeFileSync(join(src, 'bad.docx'), 'not a zip');
  const r = run(['scrub-dir', src, '--out', join(t, 'client-safe'), '--jsonl', join(t, 'c.jsonl')]);
  assert.equal(r.status, 0, r.stderr);
  for (const said of [/kinds of file it does not read\): .*scan\.png/, /keys: .*old\.key\.json/, /could not be read: .*bad\.docx/, /folders\): .*node_modules/]) assert.match(r.stderr, said);
  assert.match(readFileSync(join(t, 'client-safe/a.txt.txt'), 'utf8'), /^\[ORG_\d\] is late again/);
  const { files, map } = JSON.parse(readFileSync(join(t, 'client-safe.key.json'), 'utf8'));
  const made = Object.keys(files), slash = (p) => p.replaceAll('\\', '/');
  assert.equal(made.length, 4);
  assert.ok(!/Thibodeaux|Maria/.test(made.join() + readFileSync(join(t, 'c.jsonl'), 'utf8')), made.join());
  for (const f of made) assert.ok(existsSync(join(t, 'client-safe', f)), f);
  // the two W2 files come to one name: both are kept
  assert.deepEqual(made.filter((f) => slash(f).startsWith('vendor/')).map((f) => slash(files[f])).sort(), ['vendor/Maria Thibodeaux/W2 Maria Thibodeaux.txt', 'vendor/Maria Thibodeaux/W2 Thibodeaux.txt']);
  assert.ok(Object.values(map).includes('Maria Thibodeaux'));
});

test('scrub-dir: a document that cannot be copied does not stop the rest, names that differ in case both stay, and what a file left unread is said', async () => {
  const src = join(t, 'mixed'), out = join(t, 'mixed-safe'); mkdirSync(src);
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"', enc = new TextEncoder();
  const word = (...extra) => zip([['word/document.xml', enc.encode(`<w:document ${W}><w:body><w:p><w:r><w:t>Dr. Maria Thibodeaux called.</w:t></w:r></w:p></w:body></w:document>`)], ...extra]);
  writeFileSync(join(src, 'bad.docx'), await word(['word/fontTable.xml', enc.encode(`<w:fonts ${W}><w:font w:name="MariaThibodeaux"/></w:fonts>`)]));
  writeFileSync(join(src, 'good.docx'), await word(['word/media/image1.png', enc.encode('\x89PNG')]));
  writeFileSync(join(src, 'W2 Maria Thibodeaux.txt'), 'One.\n'); writeFileSync(join(src, 'w2 Thibodeaux.txt'), 'Two.\n'); // W2 [PERSON_1] and w2 [PERSON_1]
  const r = run(['scrub-dir', src, '--out', out]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /no copy was made: the edited copy still held \d+ value.*bad\.docx/); assert.match(r.stderr, /note: good\.docx: 1 picture/); assert.match(r.stderr, /scrubbed 3 file\(s\)/);
  const made = Object.keys(JSON.parse(readFileSync(`${out}.key.json`, 'utf8')).files);
  assert.equal(new Set(made.map((f) => f.toLowerCase())).size, 3, made.join());
  assert.deepEqual(made.filter((f) => /w2/i.test(f)).map((f) => readFileSync(join(out, f), 'utf8')).sort(), ['One.\n', 'Two.\n']);
  // nothing could be copied: no key is left to block the next try
  const only = join(t, 'only'); mkdirSync(only); writeFileSync(join(only, 'bad.docx'), readFileSync(join(src, 'bad.docx')));
  assert.equal(run(['scrub-dir', only, '--out', join(t, 'only-safe')]).status, 1); assert.ok(!existsSync(join(t, 'only-safe.key.json')));
});

test('scan: a named file it cannot read fails, and the files it passed over are listed', () => {
  const repo = join(t, 'repo2'); mkdirSync(join(repo, 'build'), { recursive: true });
  writeFileSync(join(repo, 'clean.md'), 'Nothing personal.\n'); writeFileSync(join(repo, 'photo.png'), 'x'); writeFileSync(join(repo, 'a.key.json'), '{}');
  const r = run(['scan', repo]);
  assert.equal(r.status, 0); assert.match(r.stderr, /photo\.png/); assert.match(r.stderr, /never send or commit one\): .*a\.key\.json/); assert.match(r.stderr, /folders\): .*build/);
  assert.equal(run(['scan', join(repo, 'gone.md')]).status, 2);
  writeFileSync(join(repo, 'blob.bin'), Buffer.from([1, 0, 2, 0, 0, 0, 7]));
  assert.equal(run(['scan', join(repo, 'blob.bin')]).status, 2);
  assert.equal(run(['scan']).status, 1);
});

test('restore says what it restored and what it did not, reads an Office answer, and writes only text', () => {
  const key = join(t, 'r.key.json'), ans = join(t, 'r.txt');
  writeFileSync(key, JSON.stringify({ version: 1, map: { PERSON_1: 'Maria Thibodeaux', ORG_1: 'Egret Energy LLC' } }));
  writeFileSync(ans, '[PERSON_1] of Org 1 and [PERSON_9]. [x](https://a.example/?q=[PERSON_1])\n');
  const r = run(['restore', ans, '--key', key]);
  assert.equal(r.stdout, 'Maria Thibodeaux of Egret Energy LLC and [PERSON_9]. [x](https://a.example/?q=[PERSON_1])\n');
  assert.match(r.stderr, /restored 2 placeholder\(s\); left as they are, inside links: PERSON_1; not in this key .*: PERSON_9/);
  const doc = fileURLToPath(new URL('./browser/fixture.docx', import.meta.url));
  const d = run(['restore', doc, '--key', key]); assert.equal(d.status, 0, d.stderr); assert.match(d.stdout, /Lafourche/); assert.doesNotMatch(d.stdout, /^PK/);
  assert.match(run(['restore', ans, '--key', key, '--out', join(t, 'r.docx')]).stderr, /is text/);
  assert.match(run(['restore', ans, '--key', ans]).stderr, /could not read the key/);
  assert.match(run(['restore', ans, '--key', join(t, 'nokey.json')]).stderr, /^agent-obf: could not read the key .*\n$/);
});

test('scrub: an --out that cannot be written stops before a key is left behind', () => {
  const f = join(t, 'o.txt'); writeFileSync(f, 'Maria Thibodeaux called.\n');
  assert.match(run(['scrub', f, '--detectors', 'none', '--out', join(t, 'nodir', 'x.txt')]).stderr, /no such folder/);
  assert.match(run(['scrub', f, '--detectors', 'none', '--out', t]).stderr, /is a folder/);
  assert.ok(!existsSync(f + '.key.json'));
  assert.equal(run(['scrub', f, '--detectors', 'none', '--out', join(t, 'o.out.txt')]).status, 0);
});

test('table: an unknown column, one column or a k that is no number stops it; semicolons and the word list work', () => {
  const rows = Array.from({ length: 12 }, (_, i) => `P${i} Person${i};${30 + (i % 2)};${i % 2 ? 'Welder' : 'Fitter'};Cocodrie job`);
  const csv = join(t, 'semi.csv'), words = join(t, 'w.txt'); writeFileSync(csv, 'Name;Age;Occupation;Site\n' + rows.join('\n') + '\n'); writeFileSync(words, 'Cocodrie = ORG\n');
  const r = run(['table', csv, '--k', '3', '--direct', 'Name', '--terms', words]);
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /^Age,Occupation,Site\n/); assert.ok(!/Person|Cocodrie/.test(r.stdout), r.stdout);
  assert.match(run(['table', csv, '--quasi', 'Agge']).stderr, /no column is named "Agge"; the table has: Name, Age, Occupation, Site/);
  assert.match(run(['table', csv, '--k', 'five']).stderr, /whole number/);
  writeFileSync(join(t, 'one.csv'), 'Name|Age\nA|1\n'); assert.match(run(['table', join(t, 'one.csv')]).stderr, /one column only/);
  writeFileSync(join(t, 'kept.csv'), 'Age,Wage\n30,9\n30,8\n'); assert.match(run(['table', join(t, 'kept.csv'), '--k', '2']).stderr, /left as written or only scrubbed, look them over: Wage/);
});
