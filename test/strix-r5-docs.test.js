// Fifth Strix run (range/strix_runs/gw-8787_110f): the document readers and writers, the extension's guard, PDF
// redaction and the Word add-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { scrub } from '../src/node.js';
import { extract } from '../src/docs.js';
import { scrubDocx, zip } from '../src/docx-write.js';
import { pdfWords, redactPdf } from '../src/pdf-redact.js';

const enc = new TextEncoder();
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const BODY = `<w:document ${W}><w:body><w:p><w:r><w:t>Client: Maria Thibodeaux, 337-555-0142</w:t></w:r></w:p></w:body></w:document>`;

// the extension's guard, run in a bare context; type is the event, data its clipboardData or dataTransfer
function guard(type, flavours, { trusted = true, box = { isContentEditable: false, tagName: 'TEXTAREA' } } = {}) {
  const handlers = {};
  const sent = [];
  const ctx = {
    addEventListener: (t, fn) => { handlers[t] = fn; },
    getSelection: () => ({ rangeCount: 0 }),
    DOMParser: class { parseFromString(html) { return { body: { textContent: html.replace(/<[^>]*>/g, ''), querySelectorAll: () => [] } }; } },
    document: { documentElement: { append() {} }, createElement: () => ({ attachShadow: () => ({ append() {} }), style: {}, setAttribute() {}, remove() {} }) },
    setTimeout() {},
    chrome: { runtime: { sendMessage: (m) => { sent.push(m); return new Promise(() => {}); }, onMessage: { addListener() {} } } },
  };
  vm.runInNewContext(readFileSync(new URL('../extension/content.js', import.meta.url), 'utf8'), ctx);
  const data = { getData: (t) => flavours[t] ?? '' };
  const e = { type, isTrusted: trusted, stopped: false, composedPath: () => [box], clipboardData: type === 'paste' ? data : undefined, dataTransfer: type === 'drop' ? data : undefined,
    preventDefault() { this.stopped = true; }, stopImmediatePropagation() {} };
  assert.ok(handlers[type], `no ${type} guard`);
  handlers[type](e);
  return { stopped: e.stopped, sent };
}

test('r5 #10 text dropped into the page is stopped and scrubbed, as a paste is', () => {
  const memo = 'Memo for Dr. Maria Thibodeaux, acct 4471920385, SSN 123-45-6789';
  for (const box of [{ isContentEditable: false, tagName: 'TEXTAREA' }, { tagName: 'INPUT', type: 'text' }, { tagName: 'CHAT-COMPOSER' }]) {
    const r = guard('drop', { 'text/plain': memo, 'text/html': `<p>${memo}</p>` }, { box });
    assert.equal(r.stopped, true, box.tagName);
    assert.equal(r.sent[0]?.text, memo);
  }
  // HTML only: its text is scrubbed, the page never gets the HTML
  assert.equal(guard('drop', { 'text/html': `<p>${memo}</p>` }).sent[0]?.text, memo);
  // a drop with no text (a file, a bare link list) goes to the page as before; a page's own synthetic drop is its own
  assert.equal(guard('drop', { 'text/uri-list': 'https://egret-energy.example/' }).stopped, false);
  assert.equal(guard('drop', { 'text/plain': memo }, { trusted: false }).stopped, false);
  // the paste guard is unchanged
  assert.equal(guard('paste', { 'text/plain': memo }).sent[0]?.text, memo);
});

// a .docx whose parts are given as [name, text]
const docx = (parts) => zip(parts.map(([n, t]) => [n, enc.encode(t)]));
const ms = async (f) => { const t = Date.now(); try { await f(); } catch {} return Date.now() - t; };

test('r5 #12 the Office and HTML readers and the Word writer stay linear on parts built from one tag over and over', async () => {
  const N = 200_000, rep = (s) => s.repeat(Math.ceil(N / s.length));
  const r = scrub('Client: Maria Thibodeaux, 337-555-0142');
  const cases = [
    ['a.docx', [['word/document.xml', `<w:document ${W}><w:body>${rep('<w:tab')}</w:body></w:document>`]]],
    ['a.docx', [['word/document.xml', `<w:document ${W}><w:body>${rep('<w:del ')}`]]],
    ['a.docx', [['word/document.xml', BODY], ['docProps/core.xml', `<x>${rep('<dc:creator')}`]]],
    ['a.docx', [['word/document.xml', BODY], ['docProps/custom.xml', `<x>${rep('<property')}`]]],
    ['a.docx', [['word/document.xml', BODY], ['word/_rels/document.xml.rels', rep('Target="x" ')]]],
    ['a.docx', [['word/document.xml', BODY], ['[Content_Types].xml', rep('<Override PartName="x" ').slice(0, 40_000)]]],
    ['a.xlsx', [['xl/workbook.xml', rep('<sheet name="x" ').slice(0, 40_000)]]],
    ['a.xlsx', [['xl/workbook.xml', '<sheets><sheet name="S" r:id="rId1"/></sheets>'], ['xl/_rels/workbook.xml.rels', '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/>'], ['xl/worksheets/sheet1.xml', rep('<row>')], ['xl/sharedStrings.xml', rep('<si>')]]],
    ['a.pptx', [['ppt/presentation.xml', '<p/>'], ['ppt/comments/comment1.xml', rep('<p:text')]]],
  ];
  for (const [name, parts] of cases) {
    const bytes = await docx(parts);
    const t = await ms(() => extract(bytes, name)) + (name.endsWith('.docx') ? await ms(() => scrubDocx(bytes, r)) : 0);
    assert.ok(t < 4000, `${parts.at(-1)[0]} ${JSON.stringify(parts.at(-1)[1].slice(0, 24))}… took ${t} ms`);
  }
  for (const s of ['<', '<script', '<a ']) {
    const t = await ms(() => extract(Buffer.from('<html><body>' + rep(s)), 'a.html'));
    assert.ok(t < 4000, `html of ${JSON.stringify(s)} took ${t} ms`);
  }
});

test('r5 #12 the readers still find what they found before', async () => {
  const bytes = await docx([['word/document.xml', `<w:document ${W}><w:body><w:p><w:r><w:t>Hello</w:t><w:tab/><w:t>there</w:t></w:r></w:p><w:p><w:del w:author="A"><w:r><w:delText>Teche Partners</w:delText></w:r></w:del></w:p></w:body></w:document>`],
    ['docProps/core.xml', '<cp:coreProperties xmlns:cp="c" xmlns:dc="d"><dc:creator>Remy Guidry</dc:creator></cp:coreProperties>'],
    ['docProps/custom.xml', '<Properties><property fmtid="x" pid="2" name="Matter"><vt:lpwstr>Cocodrie Holdings</vt:lpwstr></property></Properties>'],
    ['word/_rels/document.xml.rels', '<Relationships><Relationship Id="r1" Type="h" Target="mailto:maria@egret-energy.example" TargetMode="External"/></Relationships>']]);
  const { text } = await extract(bytes, 'a.docx');
  for (const want of ['Hello\tthere', '[deleted: Teche Partners]', 'Author: Remy Guidry', 'Matter: Cocodrie Holdings', 'mailto:maria@egret-energy.example']) assert.ok(text.includes(want), want);
  const xl = await docx([['xl/workbook.xml', '<sheets><sheet name="Clients" sheetId="1" r:id="rId1"/></sheets>'], ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'],
    ['xl/sharedStrings.xml', '<sst><si><t>Maria Thibodeaux</t></si></sst>'], ['xl/worksheets/sheet1.xml', '<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>337-555-0142</t></is></c></row></sheetData>']]);
  assert.equal((await extract(xl, 'a.xlsx')).text, '--- Sheet: Clients ---\nMaria Thibodeaux,337-555-0142');
  assert.equal((await extract(Buffer.from('<html><script>var maria = 1</script><p>Maria Thibodeaux</p></html>'), 'a.html')).text.trim(), 'Maria Thibodeaux');
});

test('r5 #19 a picture part that is text (an SVG), or holds a value in UTF-16 either way round, refuses the Word copy', async () => {
  const types = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>';
  const src = await docx([['[Content_Types].xml', types], ['word/document.xml', BODY]]);
  const r = scrub((await extract(src, 'a.docx')).text);
  const be = (s) => Buffer.from(s, 'utf16le').swap16();
  const svg = (inner) => `<svg xmlns="http://www.w3.org/2000/svg"><text>${inner}</text></svg>`;
  for (const [label, ext, bytes] of [
    ['an SVG with character references', 'svg', Buffer.from(svg('&#77;aria Thibodeaux'))],
    ['an SVG with the name split across spans', 'svg', Buffer.from(svg('<tspan>Maria</tspan> <tspan>Thibodeaux</tspan>'))],
    ['an SVG in UTF-16BE', 'svg', Buffer.concat([Buffer.from([0xfe, 0xff]), be(svg('Maria Thibodeaux'))])],
    ['a PNG with a UTF-16BE tail', 'png', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0x0d]), be('Maria Thibodeaux')])],
    ['a PNG with a UTF-16BE tail one byte in', 'png', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0x0d, 7]), be('Maria Thibodeaux')])],
  ]) {
    const doc = await zip([['[Content_Types].xml', enc.encode(types)], ['word/document.xml', enc.encode(BODY)], [`word/media/image1.${ext}`, bytes]]);
    await assert.rejects(scrubDocx(doc, r), /still held/, label);
  }
  // a clean SVG is copied as it is
  const clean = await zip([['[Content_Types].xml', enc.encode(types)], ['word/document.xml', enc.encode(BODY)], ['word/media/image1.svg', enc.encode(svg('Logo'))]]);
  await scrubDocx(clean, r);
});

const hasPoppler = (() => { try { execFileSync('pdftoppm', ['-v'], { stdio: 'ignore' }); return true; } catch { return false; } })();

// #17 did not reproduce: pdftotext (poppler 26.10) reads the text an annotation or a form field draws, with its box,
// so a value there is found and blacked out like one in the page body. This keeps it so.
test('r5 #17 a value in a review note or a filled-in form field is blacked out like the body', { skip: !hasPoppler && 'poppler not installed' }, () => {
  const t = mkdtempSync(join(tmpdir(), 'agent-obf-pdf-r5-'));
  const body = 'BT /F1 12 Tf 72 700 Td (Memo for Dr. Maria Thibodeaux) Tj ET';
  const note = 'BT /F1 12 Tf 2 10 Td (Reviewer note: SSN 123-45-6789) Tj ET';
  const field = 'BT /F1 12 Tf 2 10 Td (Teche Partners 4471920385) Tj ET';
  const objs = ['<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [8 0 R] >> >>', '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R /Annots [6 0 R 8 0 R] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
    '<< /Type /Annot /Subtype /FreeText /Rect [72 650 500 680] /Contents (SSN 123-45-6789) /DA (/F1 12 Tf 0 g) /AP << /N 7 0 R >> /F 4 >>',
    `<< /Type /XObject /Subtype /Form /BBox [0 0 428 30] /Resources << /Font << /F1 4 0 R >> >> /Length ${note.length} >>\nstream\n${note}\nendstream`,
    '<< /Type /Annot /Subtype /Widget /FT /Tx /T (acct) /V (Teche Partners 4471920385) /Rect [72 600 500 630] /DA (/F1 12 Tf 0 g) /AP << /N 9 0 R >> /F 4 /P 3 0 R >>',
    `<< /Type /XObject /Subtype /Form /BBox [0 0 428 30] /Resources << /Font << /F1 4 0 R >> >> /Length ${field.length} >>\nstream\n${field}\nendstream`];
  let pdf = '%PDF-1.7\n'; const off = [];
  objs.forEach((o, i) => { off.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${off.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  const src = join(t, 'annot.pdf'), out = join(t, 'out.pdf');
  writeFileSync(src, pdf, 'latin1');
  const doc = pdfWords(src);
  assert.match(doc.text, /123-45-6789[\s\S]*4471920385/);
  writeFileSync(out, redactPdf(src, doc, scrub(doc.text)).pdf);
  execFileSync('pdftoppm', ['-r', '72', '-gray', out, join(t, 'g')]);
  const pgm = readFileSync(join(t, 'g-1.pgm'));
  const [, w] = pgm.toString('latin1', 0, 40).match(/^P5\s+(\d+)\s+(\d+)\s+255\s/);
  const data = pgm.subarray(pgm.length - w * 792);
  const dark = (b) => { let d = 0, n = 0; for (let y = Math.ceil(b.y0) + 2; y < b.y1 - 2; y++) for (let x = Math.ceil(b.x0) + 1; x < b.x1 - 1; x++) { n++; if (data[y * w + x] < 40) d++; } return d / n; };
  for (const v of ['123-45-6789', '4471920385', 'Partners']) {
    const box = doc.words.find((x) => doc.text.slice(x.start, x.end) === v);
    assert.ok(box && dark(box) > 0.95, `${v} covered`);
  }
});

// the pane itself runs in Word (test/browser/office.py drives it); here, that no scrub in it goes without the list
test('r5 #28 every scrub in the Word pane uses the firm\'s word list', () => {
  const src = readFileSync(new URL('../office/taskpane.js', import.meta.url), 'utf8');
  const calls = [...src.matchAll(/\bscrub\(([^)]*)\)/g)];
  assert.ok(calls.length >= 3, 'scrub calls');
  for (const [call, args] of calls) assert.match(args, /\bterms: /, call);
  assert.match(src, /fetch\('terms\.txt'/);
  assert.doesNotMatch(src, /document\.settings/, 'the word list must never travel with the document');
});
