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
