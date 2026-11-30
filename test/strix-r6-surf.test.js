// Sixth Strix run (range/strix_runs/gw-8787_b197): the extension's firm policy and the edited Word copy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { scrub } from '../src/node.js';
import { extract, unzip } from '../src/docs.js';
import { scrubDocx, zip } from '../src/docx-write.js';

const root = new URL('../', import.meta.url);

// extension/background.js as it ships, with a stand-in chrome whose managed storage answers as `managed` says
async function background(managed) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-obf-bg-'));
  writeFileSync(join(dir, 'names.mjs'), `export default ${readFileSync(new URL('data/names.json', root), 'utf8')};`);
  const src = readFileSync(new URL('extension/background.js', root), 'utf8')
    .replace("'../data/names.json'", `'${pathToFileURL(join(dir, 'names.mjs'))}'`).replace(/'\.\.\//g, `'${root}`);
  writeFileSync(join(dir, 'background.mjs'), src);
  const store = (m) => ({
    get: async (k) => (k == null ? Object.fromEntries(m) : Object.fromEntries([].concat(k).filter((x) => m.has(x)).map((x) => [x, m.get(x)]))),
    set: async (o) => { for (const [k, v] of Object.entries(o)) m.set(k, v); },
    remove: async (k) => { for (const x of [].concat(k)) m.delete(x); },
  });
  const listeners = [], rejected = [];
  const onRejection = (e) => rejected.push(String(e));
  process.on('unhandledRejection', onRejection);
  globalThis.FIREFOX = false;
  globalThis.chrome = {
    runtime: { id: 'ext', getURL: (p) => `chrome-extension://ext/${p}`, getManifest: () => ({ version: '0' }), onMessage: { addListener: (f) => listeners.push(f) } },
    storage: { session: store(new Map()), local: store(new Map()), managed: { get: managed }, onChanged: { addListener() {} } },
    tabs: { onRemoved: { addListener() {} } },
  };
  await import(pathToFileURL(join(dir, 'background.mjs')));
  await new Promise((r) => setTimeout(r, 20));
  process.off('unhandledRejection', onRejection);
  rmSync(dir, { recursive: true, force: true });
  const sender = { id: 'ext', url: 'https://chatgpt.com/c/1', tab: { id: 7 } };
  return { rejected, ask: (msg) => new Promise((res) => listeners[0](msg, sender, res)) };
}

const FIRM = { locked: true, policy: 'block', terms: 'Cocodrie Holdings = ORG' };
const later = (ms, v) => () => new Promise((r) => setTimeout(r, ms, v));

test('r6 #1 a firm policy that answers late is never replaced by the loose defaults', async () => {
  const { ask, rejected } = await background(later(900, FIRM));
  assert.deepEqual(rejected, [], 'the startup settings() call failed');
  // the panel, asked before the policy answers: unknown, so locked and strict
  const status = await ask({ type: 'status' });
  assert.deepEqual([status.unknown, status.locked, status.enabled, status.policy], [true, true, true, 'block']);
  // a paste waits for the policy and is scrubbed with the firm's words
  const early = await ask({ type: 'scrub', text: 'Cocodrie Holdings signs today.' });
  assert.equal(early.text, '[ORG_1] signs today.', 'the paste went out without the firm policy');
  const s = await ask({ type: 'status' });
  assert.deepEqual([s.unknown, s.locked, s.policy], [false, true, 'block']);
});

test('r6 #1 a policy read that never answers keeps the panel locked and strict', async () => {
  const { ask } = await background(() => new Promise(() => {}));
  const s = await ask({ type: 'status' });
  assert.deepEqual([s.unknown, s.locked, s.enabled, s.policy, s.feedback], [true, true, true, 'block', false]);
});

test('r6 #1 a browser no admin manages keeps working: empty or refused managed storage', async () => {
  for (const managed of [later(5, {}), () => Promise.reject(new Error('Managed storage manifest not found'))]) {
    const { ask } = await background(managed);
    const s = await ask({ type: 'status' });
    assert.equal(s.locked, false); assert.equal(s.policy, 'flag');
    assert.equal((await ask({ type: 'scrub', text: 'Call 337-555-0142.' })).text, 'Call [PHONE_1].');
  }
});

// a Word document whose identifying values sit only in attributes Word shows
const enc = new TextEncoder();
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const CT = '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>';
const BODY = '<w:body><w:p><w:r><w:t>Engagement letter attached. Call about the renewal.</w:t></w:r></w:p>'
  + '<w:p><w:fldSimple w:instr=" HYPERLINK &quot;mailto:maria@egret-energy.example&quot; "><w:r><w:t>email the client</w:t></w:r></w:fldSimple></w:p>'
  + '<w:p><w:r><w:drawing><wp:docPr xmlns:wp="wp" id="1" name="Picture 1" descr="Dr. Maria Thibodeaux signing, acct 4471920385"/></w:drawing></w:r></w:p>'
  + '<w:p><w:hyperlink w:anchor="top" w:tooltip=\'Call 337-555-0142\'><w:r><w:t>top</w:t></w:r></w:hyperlink></w:p>'
  + '<w:sdt><w:sdtPr><w:alias w:val="Teche Partners LLC"/><w:tag w:val="client"/></w:sdtPr><w:sdtContent><w:p><w:r><w:t>scope</w:t></w:r></w:p></w:sdtContent></w:sdt>'
  + '</w:body>';
const VALUES = ['maria@egret-energy.example', 'Maria Thibodeaux', '4471920385', '337-555-0142', 'Teche Partners'];

test('r6 #2 text held in attributes (field code, alt text, screen tip, content-control alias) is read and scrubbed in the copy', async () => {
  for (const part of ['word/document.xml', 'word/header1.xml']) {
    const files = part === 'word/document.xml' ? [['word/document.xml', `<w:document ${W}>${BODY}</w:document>`]]
      : [['word/document.xml', `<w:document ${W}><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p></w:body></w:document>`],
        [part, `<w:hdr ${W}>${BODY.replace(/<\/?w:body>/g, '')}</w:hdr>`]];
    const src = await zip([['[Content_Types].xml', CT], ...files].map(([n, t]) => [n, enc.encode(t)]));
    const { text } = await extract(src, 'a.docx');
    for (const v of VALUES) assert.ok(text.includes(v), `${part}: the reader did not read ${v}`);
    const out = await scrubDocx(src, scrub(text));
    const copy = new TextDecoder().decode(await unzip(out).get(part)());
    assert.deepEqual(VALUES.filter((v) => copy.includes(v)), [], `${part}: the copy still holds them`);
  }
});

test('r6 #2 slide alt text and screen tips are read', async () => {
  const slide = '<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:pic><p:nvPicPr><p:cNvPr id="2" name="Picture 1" descr="Maria Thibodeaux at the signing"><a:hlinkClick r:id="" tooltip="mailto:maria@egret-energy.example"/></p:cNvPr></p:nvPicPr></p:pic></p:spTree></p:cSld></p:sld>';
  const { text } = await extract(await zip([['ppt/presentation.xml', enc.encode('<p:presentation xmlns:p="p"/>')], ['ppt/slides/slide1.xml', enc.encode(slide)]]), 'a.pptx');
  assert.ok(text.includes('Maria Thibodeaux at the signing') && text.includes('maria@egret-energy.example'), text);
});

test('r6 #2 reading attributes stays linear on parts built from one open tag or quote over and over', async () => {
  const N = 200_000, rep = (s) => s.repeat(Math.ceil(N / s.length));
  for (const unit of ['<w:x a="', "<w:alias w:val='", '<w:fldSimple w:instr="a>b" ', ' descr="']) {
    const bytes = await zip([['word/document.xml', enc.encode(`<w:document ${W}><w:body>${rep(unit)}</w:body></w:document>`)]]);
    const t = Date.now(); await extract(bytes, 'a.docx').catch(() => {});
    assert.ok(Date.now() - t < 4000, `${JSON.stringify(unit)} took ${Date.now() - t} ms`);
  }
});
