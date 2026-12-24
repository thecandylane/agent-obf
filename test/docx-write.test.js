import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrub } from '../src/node.js';
import { extract, unzip } from '../src/docs.js';
import { scrubDocx, zip } from '../src/docx-write.js';

const enc = new TextEncoder();
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const docx = (body, extra = []) => zip([
  ['[Content_Types].xml', enc.encode('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>')],
  ['word/document.xml', enc.encode(`<?xml version="1.0"?><w:document ${W}><w:body>${body}</w:body></w:document>`)],
  ['docProps/core.xml', enc.encode('<cp:coreProperties xmlns:cp="c" xmlns:dc="d"><dc:creator>Remy Guidry</dc:creator><cp:lastModifiedBy>Remy Guidry</cp:lastModifiedBy></cp:coreProperties>')],
  ...extra,
]);

test('a value split across runs is replaced in place; formatting, deletions and authors handled', async () => {
  const body = '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Dr. Maria Thibo</w:t></w:r><w:r><w:t>deaux of Egret Energy LLC</w:t></w:r><w:r><w:t xml:space="preserve"> asked for Q3.</w:t></w:r></w:p>'
    + '<w:p><w:ins w:author="Remy Guidry"><w:r><w:t>Maria agreed.</w:t></w:r></w:ins><w:del w:author="Remy Guidry"><w:r><w:delText>Call 504-555-0142</w:delText></w:r></w:del></w:p>';
  const bytes = await docx(body);
  const ex = await extract(bytes, 'memo.docx');
  const r = scrub(ex.text);
  const out = await scrubDocx(bytes, r);
  const xml = new TextDecoder().decode(await unzip(out).get('word/document.xml')());
  assert.match(xml, /<w:rPr><w:b\/><\/w:rPr><w:t xml:space="preserve">Dr\. \[PERSON_1\]<\/w:t>/);
  assert.match(xml, /<w:t xml:space="preserve"> of \[ORG_1\]<\/w:t>/);
  assert.ok(!/Thibodeaux|Thibo|deaux|Egret|504-555|w:del\b|Remy/.test(xml), xml);
  const back = (await extract(out, 'copy.docx')).text;
  assert.ok(!/Remy Guidry|Thibodeaux|Egret/.test(back), back);
  assert.match(back, /\[PERSON_1\] agreed\./);
});

test('headers, link field codes and every property the reader shows are scrubbed too', async () => {
  const bytes = await docx('<w:p><w:r><w:instrText xml:space="preserve"> HYPERLINK "mailto:ann.lee@egret.example" </w:instrText></w:r><w:r><w:t>Ann Lee called.</w:t></w:r></w:p>',
    [['word/header1.xml', enc.encode(`<w:hdr ${W}><w:p><w:r><w:t>Prepared for Ann Lee</w:t></w:r></w:p></w:hdr>`)],
     ['docProps/app.xml', enc.encode('<Properties><Company>Egret Energy LLC</Company><HyperlinkBase>https://egret.example/</HyperlinkBase></Properties>')]]);
  const r = scrub((await extract(bytes, 'a.docx')).text);
  const out = await scrubDocx(bytes, r);
  const back = (await extract(out, 'copy.docx')).text;
  assert.ok(!/Ann Lee|ann\.lee|Egret|Remy/.test(back), back);
  assert.match(back, /\[PERSON_1\] called\./);
});

test('parts the reader never shows (glossary, customXml, embeddings, thumbnail, app.xml titles, alt text) keep no value', async () => {
  const rels = (xs) => enc.encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${xs}</Relationships>`);
  const bytes = await docx('<w:p><w:r><w:t>Maria Thibodeaux of Egret Energy LLC called.</w:t></w:r></w:p>'
    + '<w:p><w:r><w:drawing><wp:docPr id="1" name="Picture 1" descr="Maria Thibodeaux signing" xmlns:wp="wp"/></w:drawing></w:r></w:p>'
    + '<w:p><w:r><w:object><o:OLEObject xmlns:o="o" ProgID="Excel.Sheet.12" r:id="rId9"/></w:object></w:r></w:p>', [
    ['word/_rels/document.xml.rels', rels('<Relationship Id="rId8" Type="glossaryDocument" Target="glossary/document.xml"/><Relationship Id="rId9" Type="package" Target="embeddings/Sheet1.xlsx"/><Relationship Id="rId7" Type="customXml" Target="../customXml/item1.xml"/>')],
    ['word/glossary/document.xml', enc.encode(`<w:glossaryDocument ${W}><w:docParts><w:docPart><w:docPartBody><w:p><w:r><w:t>Dear Maria Thibodeaux</w:t></w:r></w:p></w:docPartBody></w:docPart></w:docParts></w:glossaryDocument>`)],
    ['customXml/item1.xml', enc.encode('<client name="Maria Thibodeaux" org="Egret Energy LLC"/>')],
    ['word/embeddings/Sheet1.xlsx', enc.encode('PK... Maria Thibodeaux ...')],
    ['docProps/thumbnail.jpeg', enc.encode('\xff\xd8 Maria Thibodeaux')],
    ['_rels/.rels', rels('<Relationship Id="rId1" Type="officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="thumbnail" Target="docProps/thumbnail.jpeg"/>')],
    ['docProps/app.xml', enc.encode('<Properties xmlns:vt="vt"><TitlesOfParts><vt:vector size="1"><vt:lpstr>Maria Thibodeaux</vt:lpstr></vt:vector></TitlesOfParts></Properties>')],
  ]);
  const r = scrub((await extract(bytes, 'a.docx')).text);
  const out = await scrubDocx(bytes, r);
  const entries = unzip(out);
  for (const name of ['word/glossary/document.xml', 'customXml/item1.xml', 'word/embeddings/Sheet1.xlsx', 'docProps/thumbnail.jpeg']) assert.ok(!entries.has(name), name);
  for (const [name, read] of entries) {
    const s = new TextDecoder().decode(await read());
    assert.ok(!/Thibodeaux|Egret/.test(s), `${name}: ${s}`);
    assert.ok(!/glossary|embeddings|customXml|thumbnail|OLEObject/.test(s), `${name} still points at a dropped part: ${s}`);
  }
});

test('a value the scrub cannot reach in some other part stops the copy', async () => {
  // split across two text nodes that are no text run: replaced in neither node
  const bytes = await docx('<w:p><w:r><w:t>Maria Thibodeaux called.</w:t></w:r></w:p>',
    [['word/diagrams/data1.xml', enc.encode('<dgm:dataModel xmlns:dgm="d" xmlns:a="a"><dgm:x>Maria Thibo</dgm:x><dgm:x>deaux</dgm:x></dgm:dataModel>')]]);
  const r = scrub((await extract(bytes, 'a.docx')).text);
  await assert.rejects(scrubDocx(bytes, r), /not written/);
});

test('charts, SmartArt, header links, document variables: read, found and replaced though the body never names them', async () => {
  const rels = (t) => enc.encode(`<Relationships><Relationship Id="r1" Type="hyperlink" Target="${t}" TargetMode="External"/></Relationships>`);
  const drawing = (t) => `<a:p><a:r><a:t>${t}</a:t></a:r></a:p>`;
  const bytes = await docx('<w:p><w:r><w:t>Revenue by client is in the chart.</w:t></w:r></w:p>', [
    ['word/charts/chart1.xml', enc.encode(`<c:chartSpace xmlns:c="c" xmlns:a="a"><c:title><c:tx><c:rich>${drawing('Sales to Pelican Marine LLC')}</c:rich></c:tx></c:title><c:ser>
      <c:cat><c:strRef><c:f>'Heron Group LLC'!$A$2:$A$3</c:f><c:strCache><c:pt idx="0"><c:v>Bayou Freight Inc</c:v></c:pt><c:pt idx="1"><c:v>Dr. Maria Thibodeaux</c:v></c:pt></c:strCache></c:strRef></c:cat>
      <c:val><c:numRef><c:f>Sheet1!$B$2:$B$3</c:f><c:numCache><c:formatCode>General</c:formatCode><c:pt idx="0"><c:v>41200</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:chartSpace>`)],
    ['word/diagrams/data1.xml', enc.encode(`<dgm:dataModel xmlns:dgm="d" xmlns:a="a"><dgm:t><a:p><a:r><a:t>Mr. Kedrin </a:t></a:r><a:r><a:t>Olufsen, partner</a:t></a:r></a:p></dgm:t></dgm:dataModel>`)],
    ['word/diagrams/drawing1.xml', enc.encode(`<dsp:drawing xmlns:dsp="s" xmlns:a="a">${drawing('Mr. Kedrin Olufsen, partner')}</dsp:drawing>`)],
    ['word/settings.xml', enc.encode(`<w:settings ${W}><w:docVars><w:docVar w:name="Client" w:val="Cocodrie Holdings LLC"/></w:docVars></w:settings>`)],
    ['word/_rels/header1.xml.rels', rels('mailto:ann.lee@egret.example')],
    ['word/people.xml', enc.encode('<w15:people xmlns:w15="w15"><w15:person w15:author="Remy Guidry"/></w15:people>')],
    ['word/webextensions/webextension1.xml', enc.encode('<we:property name="last" value="Maria Thibodeaux"/>')],
    ['word/media/image1.png', enc.encode('\x89PNG')],
  ]);
  const ex = await extract(bytes, 'a.docx');
  assert.match(ex.text, /--- Charts ---\nSales to Pelican Marine LLC\nHeron Group LLC\nBayou Freight Inc\nDr\. Maria Thibodeaux\n/);
  assert.equal(ex.text.split('Kedrin Olufsen').length, 2, 'SmartArt kept twice in the file is listed once');
  assert.ok(!/41200|General/.test(ex.text), 'a chart\'s figures are not text');
  assert.ok(ex.notes.some((n) => /^1 picture in the file was not read/.test(n)), ex.notes.join('\n'));
  const out = await scrubDocx(bytes, scrub(ex.text));
  const parts = unzip(out);
  assert.ok(!parts.has('word/webextensions/webextension1.xml'));
  for (const [name, read] of parts) {
    const xml = new TextDecoder().decode(await read());
    assert.ok(!/Pelican|Heron|Bayou|Thibodeaux|Kedrin|Olufsen|Cocodrie|ann\.lee|Remy/.test(xml), `${name}: ${xml}`);
  }
});
