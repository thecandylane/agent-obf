// The fourth Strix pentest (November 2026): the Word copy's parts kept verbatim and schema-named attributes (#6), the
// guard's config file as a pipe or a link (#7), the key written through a planted link (#8), the hook's Grep of a
// hard link (#11) and scrub-dir's --out through a link (#12). The extension's HTML paste (#9) is in
// extension-paste.test.js and the add-in's kept values (#10) in test/browser/office.py.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extract, unzip } from '../src/docs.js';
import { scrubDocx, zip } from '../src/docx-write.js';
import { scrub } from '../src/node.js';
import { protectedBy } from '../src/guard.js';

const t = mkdtempSync(join(tmpdir(), 'agent-obf-r4m-'));
const cli = fileURLToPath(new URL('../bin/agent-obf.js', import.meta.url));
const hook = fileURLToPath(new URL('../bin/agent-obf-hook.js', import.meta.url));
const enc = new TextEncoder();
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const BODY = 'Client memo: Maria Thibodeaux, 337-555-0142, SSN 123-45-6789.';
// a one-pixel PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const docx = (extra = [], rel = '', types = '') => zip([
  ['[Content_Types].xml', enc.encode(`<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>${types}</Types>`)],
  ['word/document.xml', enc.encode(`<?xml version="1.0"?><w:document ${W}><w:body><w:p><w:r><w:t>${BODY}</w:t></w:r></w:p></w:body></w:document>`)],
  ['word/_rels/document.xml.rels', enc.encode(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>${rel}</Relationships>`)],
  ['word/media/image1.png', PNG],
  ['word/fonts/font1.odttf', Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])],
  ...extra,
]);
const r = scrub(BODY);

test('#6: a value in a media part, or in a schema-named attribute, refuses the copy', async () => {
  const cases = {
    'an image with text after it': await docx([['word/media/image1.png', Buffer.concat([PNG, Buffer.from('Maria Thibodeaux')])]]),
    'an image with the value in UTF-16': await docx([['word/media/image1.png', Buffer.concat([PNG, Buffer.from('Maria Thibodeaux', 'utf16le')])]]),
    'a font with the value inside': await docx([['word/fonts/font1.odttf', Buffer.from('xxMaria Thibodeauxxx')]]),
    'a Type= attribute': await docx([], '<Relationship Id="rId9" Type="Maria Thibodeaux" Target="styles.xml"/>'),
    'a ContentType= attribute': await docx([], '', '<Override PartName="/word/document.xml" ContentType="Maria Thibodeaux"/>'),
    'a percent-escaped link': await docx([], '<Relationship Id="rId8" Type="http://x/hyperlink" Target="https://example.test/?n=Maria%20Thibodeaux" TargetMode="External"/>'),
  };
  for (const [name, doc] of Object.entries(cases)) await assert.rejects(scrubDocx(doc, r), /still held/, name);
  // a text file the package keeps under word/media is never copied
  const out = await scrubDocx(await docx([['word/media/client-notes.txt', Buffer.from('Maria Thibodeaux')]]), r);
  assert.ok(!unzip(out).has('word/media/client-notes.txt'));
});

test('#6: a clean document with an image and a font is written, both unchanged', async () => {
  const bytes = await scrubDocx(await docx(), r);
  const out = unzip(bytes);
  assert.deepEqual(Buffer.from(await out.get('word/media/image1.png')()), PNG);
  assert.equal((await out.get('word/fonts/font1.odttf')()).length, 8);
  assert.match((await extract(bytes, 'c.docx')).text, /\[PERSON_1\]/);
});

test('#7: a config that is a pipe or a link out of its folder is refused, never read or waited on', { skip: process.platform === 'win32' && 'the folder guard does not run on Windows' }, () => {
  const pipe = join(t, 'pipe');
  mkdirSync(pipe);
  execFileSync('mkfifo', [join(pipe, '.agent-obf.json')]);
  writeFileSync(join(pipe, 'memo.txt'), BODY);
  // in a child process, so a hang is a timeout and not a stuck test run
  const res = spawnSync('node', ['--input-type=module', '-e', `import { protectedBy } from ${JSON.stringify(new URL('../src/guard.js', import.meta.url).href)}; try { protectedBy(${JSON.stringify(join(pipe, 'memo.txt'))}); console.log('read'); } catch (e) { console.log('refused: ' + e.message); }`], { timeout: 5000 });
  assert.notEqual(res.signal, 'SIGTERM', 'the guard hung on a pipe');
  assert.match(res.stdout.toString(), /refused: .*regular file/);

  const outside = join(t, 'outside.json');
  writeFileSync(outside, JSON.stringify({ categories: { ssn: false } }));
  const linked = join(t, 'linked');
  mkdirSync(linked);
  symlinkSync(outside, join(linked, '.agent-obf.json'));
  assert.throws(() => protectedBy(join(linked, 'memo.txt')), /regular file/);
  // a link to a file in the same folder is still a config
  const inside = join(t, 'inside');
  mkdirSync(inside);
  writeFileSync(join(inside, 'policy.json'), '{"detectors":["x"]}');
  symlinkSync('policy.json', join(inside, '.agent-obf.json'));
  assert.deepEqual(protectedBy(join(inside, 'memo.txt')).config.detectors, ['x']);
});

test('#8: a key is never written through a planted link', () => {
  const src = join(t, 'k8/client');
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, 'memo.txt'), BODY + '\n');
  const sink = join(t, 'k8/sink');
  writeFileSync(sink, '');
  symlinkSync(sink, join(t, 'k8/out.key.json'));
  const run = (args) => spawnSync('node', [cli, ...args], { env: { ...process.env, HOME: t } });
  const a = run(['scrub-dir', src, '--out', join(t, 'k8/out')]);
  assert.notEqual(a.status, 0);
  assert.equal(readFileSync(sink, 'utf8'), '', 'the key went through the link');
  assert.ok(lstatSync(join(t, 'k8/out.key.json')).isSymbolicLink());
  // --key, even with --force
  symlinkSync(sink, join(t, 'k8/my.key'));
  const b = run(['scrub', join(src, 'memo.txt'), '--out', join(t, 'k8/memo.out'), '--key', join(t, 'k8/my.key'), '--force']);
  assert.notEqual(b.status, 0);
  assert.equal(readFileSync(sink, 'utf8'), '');
  // a plain key is written, readable only by its owner, with no temporary file left
  const c = run(['scrub', join(src, 'memo.txt'), '--out', join(t, 'k8/memo.out'), '--key', join(t, 'k8/real.key')]);
  assert.equal(c.status, 0, c.stderr.toString());
  assert.match(readFileSync(join(t, 'k8/real.key'), 'utf8'), /Thibodeaux/);
  if (process.platform !== 'win32') assert.equal(lstatSync(join(t, 'k8/real.key')).mode & 0o777, 0o600);
  assert.ok(!readdirSync(join(t, 'k8')).some((f) => f.endsWith('.tmp')));
});

test('#11: a Grep of a hard link to a protected file asks, as Read does', { skip: process.platform === 'win32' && 'the folder guard does not run on Windows' }, () => {
  const dir = join(t, 'g11/client');
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(t, 'g11/open'));
  writeFileSync(join(dir, '.agent-obf.json'), '{}');
  writeFileSync(join(dir, 'memo.txt'), BODY);
  linkSync(join(dir, 'memo.txt'), join(t, 'g11/open/notes.txt'));
  writeFileSync(join(t, 'g11/open/plain.txt'), 'nothing');
  const grep = (path) => {
    const out = execFileSync('node', [hook], { input: JSON.stringify({ session_id: 's', cwd: t, tool_name: 'Grep', tool_input: { pattern: 'Maria', path } }), env: { ...process.env, AGENT_OBF_HOME: join(t, 'home') } }).toString();
    return out ? JSON.parse(out).hookSpecificOutput.permissionDecision : null;
  };
  assert.equal(grep(join(t, 'g11/open/notes.txt')), 'ask');
  assert.equal(grep(join(t, 'g11/open/plain.txt')), null);
});

test('#12: scrub-dir refuses an --out that reaches the source through a link, or holds it', () => {
  const src = join(t, 'd12/client');
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, 'memo.txt'), BODY + '\n');
  symlinkSync(src, join(t, 'd12/out'));
  const run = (out) => spawnSync('node', [cli, 'scrub-dir', src, '--out', out], { env: { ...process.env, HOME: t } });
  for (const out of [join(t, 'd12/out'), join(t, 'd12/out/sub/deeper'), join(t, 'd12')]) {
    const res = run(out);
    assert.notEqual(res.status, 0, out);
    assert.match(res.stderr.toString(), /--out/);
  }
  assert.deepEqual(readdirSync(src), ['memo.txt']);
  assert.equal(run(join(t, 'd12/elsewhere')).status, 0);
});
