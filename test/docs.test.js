// Office files: the body and everything that hides around it (author, company, comments, tracked deletions, footers,
// link targets) come out as text, and none of it survives a scrub. The files are built here, one stored and one
// deflated entry at a time, so the test needs no fixture and no library.
import test from 'node:test';
import assert from 'node:assert/strict';
import { extract, unzip } from '../src/docs.js';
import { scrub } from '../src/node.js';

async function deflate(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

/** A zip of { name: text }: the odd entries deflated, the even ones stored. CRCs are 0; the reader doesn't check them. */
async function zip(files) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let off = 0, n = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = enc.encode(text);
    const method = n++ % 2 ? 8 : 0;
    const data = method ? await deflate(raw) : raw;
    const nm = enc.encode(name);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(8, method, true);
    local.setUint32(18, data.length, true); local.setUint32(22, raw.length, true); local.setUint16(26, nm.length, true);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true); cd.setUint16(10, method, true);
    cd.setUint32(20, data.length, true); cd.setUint32(24, raw.length, true); cd.setUint16(28, nm.length, true); cd.setUint32(42, off, true);
    parts.push(new Uint8Array(local.buffer), nm, data);
    central.push(new Uint8Array(cd.buffer), nm);
    off += 30 + nm.length + data.length;
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, n, true); end.setUint16(10, n, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, off, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
  let at = 0;
  for (const p of all) { out.set(p, at); at += p.length; }
  return out;
}

const W = (body) => `<?xml version="1.0"?><w:document xmlns:w="w"><w:body>${body}</w:body></w:document>`;
const P = (t) => `<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;

test('docx: body, tracked deletions, comments, footer, link targets and file properties all come out and are scrubbed', async () => {
  const docx = await zip({
    'word/document.xml': W(P('Engagement letter for Egret Energy Partners LLC.') + P('Contact: Kedrin Olu, kolu@egretenergy.example') +
      `<w:p><w:del w:author="Maria Thibodeaux"><w:r><w:delText>Fee waived for Bayou Freight Inc</w:delText></w:r></w:del></w:p>`),
    'word/comments.xml': `<w:comments xmlns:w="w"><w:comment w:author="Remy Fontenot" w:initials="RF">${P('Ask Remy about the &amp; clause')}</w:comment></w:comments>`,
    'word/footer1.xml': `<w:ftr xmlns:w="w">${P('Teche Consulting Group · Confidential')}</w:ftr>`,
    'word/_rels/document.xml.rels': `<Relationships><Relationship Id="r1" Target="https://portal.egretenergy.example/deal/889" TargetMode="External"/></Relationships>`,
    'docProps/core.xml': '<cp:coreProperties><dc:creator>Maria Thibodeaux</dc:creator><cp:lastModifiedBy>Remy Fontenot</cp:lastModifiedBy><dc:title>Egret deal memo</dc:title></cp:coreProperties>',
    'docProps/app.xml': '<Properties><Company>Teche Consulting Group</Company></Properties>',
  });
  const { text, kind, notes } = await extract(docx, 'memo.docx');
  assert.equal(kind, 'docx');
  for (const bit of ['Egret Energy Partners LLC', 'Bayou Freight', 'Remy Fontenot', 'Teche Consulting Group', 'portal.egretenergy.example', 'Author: Maria Thibodeaux', 'the & clause']) {
    assert.ok(text.includes(bit), `extracted text is missing ${bit}:\n${text}`);
  }
  assert.ok(notes.some((n) => /deleted/.test(n)), 'tracked deletions are pointed out');
  const r = scrub(text, { terms: 'Egret = ORG\nBayou Freight = ORG' });
  for (const bit of ['Egret', 'Kedrin', 'kolu', 'Maria', 'Thibodeaux', 'Remy', 'Fontenot', 'Teche', 'Bayou']) assert.equal(r.text.includes(bit), false, `${bit} survived:\n${r.text}`);
});

test('xlsx: shared strings, inline strings and numbers become CSV; identifying columns go, figures stay', async () => {
  const xlsx = await zip({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Clients" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><t>Client Name</t></si><si><t>Revenue</t></si><si><t>Egret Energy</t></si><si><r><t>Bayou </t></r><r><t>Freight</t></r></si></sst>',
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
      <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>4200000</v></c></row>
      <row r="3"><c r="A3" t="s"><v>3</v></c><c r="B3"><v>1350000</v></c></row></sheetData></worksheet>`,
    'docProps/core.xml': '<cp:coreProperties><dc:creator>Maria Thibodeaux</dc:creator></cp:coreProperties>',
  });
  const { text } = await extract(xlsx, 'clients.xlsx');
  assert.match(text, /Client Name,Revenue\nEgret Energy,4200000\nBayou Freight,1350000/);
  const r = scrub(text);
  assert.equal(/Egret|Bayou|Maria/.test(r.text), false, r.text);
  assert.match(r.text, /,4200000\n/);
});

test('unzip refuses what it cannot read safely', async () => {
  assert.throws(() => unzip(new Uint8Array(100)), /not a zip/);
  await assert.rejects(extract(new TextEncoder().encode('%PDF-1.7 ...'), 'a.pdf'), /pdftotext/);
  await assert.rejects(extract(new Uint8Array(4), 'old.doc'), /save it as \.docx/);
  await assert.rejects(extract(new Uint8Array([0x50, 0x4b, 3, 4]), 'libreoffice.odt'), /save it as \.docx/);
  // RTF read as text would hide José from every check
  for (const name of ['memo.rtf', 'memo.txt']) await assert.rejects(extract(new TextEncoder().encode("{\\rtf1\\ansi Jos\\'e9 Guidry}"), name), /save it as \.docx/);
});

test('pptx and xlsx: chart labels, SmartArt and text boxes come out too', async () => {
  const chart = '<c:chartSpace><c:cat><c:strCache><c:pt idx="0"><c:v>Bayou Freight</c:v></c:pt></c:strCache></c:cat></c:chartSpace>';
  const pptx = await extract(await zip({
    'ppt/presentation.xml': '<p:presentation/>', 'ppt/slides/slide1.xml': '<p:sld><a:p><a:r><a:t>Overview</a:t></a:r></a:p></p:sld>',
    'ppt/charts/chart1.xml': chart, 'ppt/diagrams/data1.xml': '<dgm:t><a:p><a:r><a:t>Egret Energy</a:t></a:r></a:p></dgm:t>',
  }), 'deck.pptx');
  assert.match(pptx.text, /--- Charts ---\nBayou Freight\n\n--- Diagrams ---\nEgret Energy/);
  const xlsx = await extract(await zip({
    'xl/workbook.xml': '<workbook/>', 'xl/_rels/workbook.xml.rels': '<Relationships/>', 'xl/charts/chart1.xml': chart,
    'xl/drawings/drawing1.xml': '<xdr:wsDr><xdr:sp><a:p><a:r><a:t>Ask Kedrin Olu</a:t></a:r></a:p></xdr:sp></xdr:wsDr>',
  }), 'book.xlsx');
  assert.match(xlsx.text, /--- Charts ---\nBayou Freight\n\n--- Other text ---\nAsk Kedrin Olu/);
});

test('a line break with its own formatting, and a fixed hyphen, are read as Word and PowerPoint show them', async () => {
  const slide = await extract(await zip({ 'ppt/presentation.xml': '<p:presentation/>', 'ppt/slides/slide1.xml': '<p:sld><a:p><a:r><a:t>Teche Partners</a:t></a:r><a:br><a:rPr lang="en-US"/></a:br><a:r><a:t>Date: 3 May</a:t></a:r></a:p></p:sld>' }), 'deck.pptx');
  assert.match(slide.text, /Teche Partners\nDate: 3 May/);
  const memo = await extract(await zip({ 'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>337</w:t><w:noBreakHyphen/><w:t>555</w:t></w:r></w:p></w:body></w:document>' }), 'memo.docx');
  assert.match(memo.text, /337-555/);
});
