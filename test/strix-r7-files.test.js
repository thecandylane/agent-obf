// Seventh Strix run (range/strix_runs/gw-8787_a9c7): files the tool writes, the edited Word copy, the extension.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { scrub } from '../src/node.js';
import { extract, unzip } from '../src/docs.js';
import { scrubDocx, zip } from '../src/docx-write.js';

const cli = new URL('../bin/agent-obf.js', import.meta.url).pathname;
const t = mkdtempSync(join(tmpdir(), 'agent-obf-r7-'));
const run = (args, input) => spawnSync('sh', ['-c', 'umask 022 && exec node "$@"', 'sh', cli, ...args], { input, encoding: 'utf8', env: { ...process.env, HOME: t } });

test('r7 #3 restore --out writes the real values readable only by their owner', () => {
  writeFileSync(join(t, 'a.txt'), 'Dear Dr. Maria Thibodeaux, maria@egret-energy.example, 337-555-0142.\n');
  assert.equal(run(['scrub', join(t, 'a.txt'), '--out', join(t, 's.txt'), '--key', join(t, 'k.json')]).status, 0);
  const r = run(['restore', join(t, 's.txt'), '--key', join(t, 'k.json'), '--out', join(t, 'restored.txt')]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(join(t, 'restored.txt'), 'utf8'), /Maria Thibodeaux/);
  assert.equal(statSync(join(t, 'restored.txt')).mode & 0o777, 0o600);
});

const enc = new TextEncoder();
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const TYPES = '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>';
const docx = (body, extra = []) => zip([['[Content_Types].xml', enc.encode(TYPES)],
  ['word/document.xml', enc.encode(`<?xml version="1.0"?><w:document ${W}><w:body><w:p><w:r><w:t xml:space="preserve">${body}</w:t></w:r></w:p></w:body></w:document>`)],
  ...extra.map(([n, d]) => [n, typeof d === 'string' ? enc.encode(d) : d])]);
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const part = async (out, name) => Buffer.from(await unzip(out).get(name)());

test('r7 #4 a found value under 4 bytes in a picture or font never reaches the Word copy', async () => {
  for (const v of ['Lee', 'Wu']) {
    const bytes = await docx(`${v} called about the matter.`, [['word/media/image1.png', new Uint8Array([...PNG, ...enc.encode(`tEXtArtist\0${v}`)])]]);
    const r = scrub((await extract(bytes, 'a.docx')).text);
    assert.ok(r.entities.some((e) => e.values.includes(v)), v);
    const out = await scrubDocx(bytes, r);
    assert.ok(!(await part(out, 'word/media/image1.png')).includes(v), `${v} left in the picture`);
  }
  // a picture that holds no value, and a font, are copied as they are
  const img = new Uint8Array([...PNG, ...Array.from({ length: 4096 }, (_, i) => (i * 37) & 0x5f)]);
  const bytes = await docx('Lee called.', [['word/media/image1.png', img], ['word/fonts/font1.odttf', img]]);
  const out = await scrubDocx(bytes, scrub((await extract(bytes, 'a.docx')).text));
  assert.deepEqual(new Uint8Array(await part(out, 'word/media/image1.png')), img);
  assert.deepEqual(new Uint8Array(await part(out, 'word/fonts/font1.odttf')), img);
});

test('r7 #10 a found value in another case, width or spacing refuses the Word copy', async () => {
  const terms = 'Teche Partners\n';
  const styles = (name, id = 'Heading1') => ['word/styles.xml', `<?xml version="1.0"?><w:styles ${W}><w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/></w:style></w:styles>`];
  for (const [label, extra] of [
    ['capitals', [styles('TECHE PARTNERS')]],
    ["Word's space-stripped styleId", [styles('[PRIVATE_1]', 'TechePartners')]],
    ['a zero-width space', [styles('Teche​ Partners')]],
    ['full width', [['word/theme/theme1.xml', '<a:theme xmlns:a="a" name="Ｔｅｃｈｅ Ｐａｒｔｎｅｒｓ"/>']]],
    ['a document variable', [['word/settings.xml', `<w:settings ${W}><w:docVars><w:docVar w:name="Matter" w:val="teche-partners"/></w:docVars></w:settings>`]]],
  ]) {
    const bytes = await docx('Matter for Teche Partners. Contact Dr. Maria Thibodeaux, 337-555-0142.', extra);
    const r = scrub((await extract(bytes, 'a.docx')).text, { terms });
    await assert.rejects(scrubDocx(bytes, r), /still held/, label);
  }
  // an ordinary document still gives a copy: styles, fonts and a theme hold no value
  const bytes = await docx('Matter for Teche Partners. Contact Dr. Maria Thibodeaux, 337-555-0142, on 2024-03-14 (v2.3.1, AT&amp;T).', [
    styles('heading 1'), ['word/fontTable.xml', `<w:fonts ${W}><w:font w:name="Times New Roman"/><w:font w:name="Calibri"/></w:fonts>`],
    ['word/theme/theme1.xml', '<a:theme xmlns:a="a" name="Office Theme"/>']]);
  const out = await scrubDocx(bytes, scrub((await extract(bytes, 'a.docx')).text, { terms }));
  assert.match((await extract(out, 'copy.docx')).text, /\[PRIVATE_1\]\. Contact \[PERSON_1\], \[PHONE_1\], on 2024-03-14 \(v2\.3\.1, AT&T\)/);
});

// Not a Strix finding: Firefox's built-in data consent. The extension collects nothing by default; the feedback a
// person chooses to send is declared optional, and the background sends it only once Firefox says it was allowed.
test('r7 feedback from the Firefox extension is declared optional data and sent only once allowed', async () => {
  const build = readFileSync(new URL('../scripts/build-extension.mjs', import.meta.url), 'utf8');
  const declared = Function(`return ${build.match(/data_collection_permissions: (\{[^}]*\})/)[1]}`)();
  assert.deepEqual(declared, { required: ['none'], optional: ['technicalAndInteraction', 'personallyIdentifyingInfo'] });

  const root = new URL('../', import.meta.url);
  const dir = mkdtempSync(join(tmpdir(), 'agent-obf-ff-'));
  writeFileSync(join(dir, 'names.mjs'), `export default ${readFileSync(new URL('data/names.json', root), 'utf8')};`);
  writeFileSync(join(dir, 'background.mjs'), readFileSync(new URL('extension/background.js', root), 'utf8')
    .replace("'../data/names.json'", `'${pathToFileURL(join(dir, 'names.mjs'))}'`).replace(/'\.\.\//g, `'${root}`));
  const store = () => ({ get: async () => ({}), set: async () => {}, remove: async () => {} });
  const listeners = [], posted = [];
  let granted = [];
  globalThis.FIREFOX = true;
  globalThis.chrome = {
    runtime: { id: 'ext', getURL: (p) => `moz-extension://ext/${p}`, getManifest: () => ({ version: '0' }), onMessage: { addListener: (f) => listeners.push(f) } },
    storage: { session: store(), local: store(), managed: { get: async () => ({}) }, onChanged: { addListener() {} } },
    permissions: { getAll: async () => ({ permissions: [], origins: [], data_collection: granted }) },
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { posted.push(JSON.parse(init.body)); return new Response('{}'); };
  try {
    await import(pathToFileURL(join(dir, 'background.mjs')));
    const panel = { id: 'ext', url: 'moz-extension://ext/panel.html' };
    const send = (msg) => new Promise((res) => listeners[0]({ type: 'feedback-send', tabId: 1, kind: 'bug', message: 'Pasting into the Teche Partners memo broke.', ...msg }, panel, res));
    assert.match((await send({})).error, /not been allowed/);
    granted = ['technicalAndInteraction'];
    assert.match((await send({ contact: 'maria@egret-energy.example' })).error, /not been allowed/, 'an email went without personal-data consent');
    assert.equal(posted.length, 0);
    assert.deepEqual(await send({}), { ok: true });
    granted = ['technicalAndInteraction', 'personallyIdentifyingInfo'];
    assert.deepEqual(await send({ contact: 'maria@egret-energy.example' }), { ok: true });
    assert.equal(posted.length, 2);
  } finally { globalThis.fetch = realFetch; }
});
