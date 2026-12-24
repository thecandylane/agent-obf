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

test('nothing in the copy that the text does not show: a name in any part a person never sees', async () => {
  const N = 'Quillfeather', T = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const rels = (type, target, mode = ' TargetMode="External"') => enc.encode(`<Relationships><Relationship Id="rId1" Type="${T}/${type}" Target="${target}"${mode}/></Relationships>`);
  const settings = (x) => ['word/settings.xml', enc.encode(`<w:settings ${W}>${x}</w:settings>`)];
  const chart = (x) => ['word/charts/chart1.xml', enc.encode(`<c:chartSpace xmlns:c="c" xmlns:a="a">${x}</c:chartSpace>`)];
  const p = (x) => `<w:p>${x}<w:r><w:t>Text.</w:t></w:r></w:p>`;
  const cases = {
    // [body, extra parts]
    'the template the file came from': ['', [['word/_rels/settings.xml.rels', rels('attachedTemplate', `file:///C:/${N}/a.dotx`)], settings('<w:attachedTemplate r:id="rId1"/>')]],
    'a linked workbook': ['', [chart('<c:externalData r:id="rId1"/>'), ['word/charts/_rels/chart1.xml.rels', rels('oleObject', `file:///C:/${N}.xlsx`)]]],
    'a linked picture': ['', [['word/_rels/document.xml.rels', rels('image', `file:///C:/${N}.png`)]]],
    'a link to a file': ['', [['word/_rels/document.xml.rels', rels('hyperlink', `file:///C:/${N}.pdf`)]]],
    'a mail merge': ['', [settings(`<w:mailMerge><w:connectString w:val="C:\\${N}.xlsx"/><w:query w:val="SELECT * FROM ${N}"/></w:mailMerge>`)]],
    'a document variable': ['', [settings(`<w:docVars><w:docVar w:name="${N}" w:val="${N}"/></w:docVars>`)]],
    'a caption label': ['', [settings(`<w:captions><w:caption w:name="${N}"/></w:captions>`)]],
    'a chart sheet': ['', [chart(`<c:f>Sheet1!$B$2,'${N}'!$B$2</c:f><c15:f>[${N}.xlsx]Sheet1!$B$2</c15:f>`)]],
    'a pivot table': ['', [chart(`<c:pivotSource><c:name>[${N}.xlsx]Pivot</c:name></c:pivotSource>`)]],
    'a chart number format': ['', [chart(`<c:numFmt formatCode="&quot;${N} &quot;#,##0"/><c:numCache><c:formatCode>"${N}"0</c:formatCode></c:numCache>`)]],
    'a SmartArt hint': ['', [['word/diagrams/data1.xml', enc.encode(`<dgm:dataModel xmlns:dgm="d" xmlns:a="a"><dgm:prSet phldrT="${N}"/><dgm:title val="${N}"/></dgm:dataModel>`)]]],
    'a style': [`<w:p><w:pPr><w:pStyle w:val="${N}"/></w:pPr><w:r><w:t>Text.</w:t></w:r></w:p>`, [['word/styles.xml', enc.encode(`<w:styles ${W}><w:style w:type="paragraph" w:customStyle="1" w:styleId="${N}"><w:name w:val="${N} letter"/><w:aliases w:val="${N}"/><w:basedOn w:val="Normal"/></w:style></w:styles>`)]]],
    'the theme': ['', [['word/theme/theme1.xml', enc.encode(`<a:theme xmlns:a="a" name="${N}"><a:clrScheme name="${N}"/></a:theme>`)]]],
    'a list': ['', [['word/numbering.xml', enc.encode(`<w:numbering ${W}><w:abstractNum><w:name w:val="${N}"/><w:lvl><w:lvlText w:val="${N} %1"/></w:lvl></w:abstractNum></w:numbering>`)]]],
    'a bookmark': [p(`<w:bookmarkStart w:id="0" w:name="${N}_deal"/><w:bookmarkEnd w:id="0"/><w:hyperlink w:anchor="${N}_deal"/>`), []],
    'a picture name': [p(`<w:drawing><wp:docPr id="1" name="${N}.png" descr="x"/><pic:cNvPr id="1" name="${N}.png"/></w:drawing><w:pict><v:shape id="${N}" alt="x"/></w:pict>`), []],
    'a watermark': [p(`<w:pict><v:shape id="x"><v:textpath string="${N}"/></v:shape></w:pict>`), []],
    "a table's alt text": [`<w:tbl><w:tblPr><w:tblCaption w:val="${N}"/><w:tblDescription w:val="${N}"/></w:tblPr></w:tbl>`, []],
    'a content control': [`<w:sdt><w:sdtPr><w:alias w:val="${N}"/><w:placeholder><w:docPart w:val="${N}"/></w:placeholder><w:dataBinding w:xpath="/${N}"/></w:sdtPr></w:sdt>`, []],
    'a smart tag': [p(`<w:smartTag w:uri="x" w:element="${N}"><w:smartTagPr><w:attr w:name="n" w:val="${N}"/></w:smartTagPr></w:smartTag>`), []],
    "an add-in's field data": [p(`<w:r><w:fldChar w:fldCharType="begin"><w:fldData>${N}</w:fldData></w:fldChar></w:r>`), []],
    'who may edit a range': [p(`<w:permStart w:id="1" w:ed="${N}@egret.example"/><w:permEnd w:id="1"/>`), []],
    'people': ['', [['word/people.xml', enc.encode(`<w15:people xmlns:w15="w15"><w15:person w15:author="${N}"><w15:presenceInfo w15:userId="${N}"/></w15:person></w15:people>`)]]],
    'the properties': ['', [['docProps/app.xml', enc.encode(`<Properties><Template>${N}.dotm</Template><TitlesOfParts><vt:lpstr>${N}</vt:lpstr></TitlesOfParts></Properties>`)], ['docProps/custom.xml', enc.encode(`<Properties><property name="a" linkTarget="${N}"><vt:lpwstr>b</vt:lpwstr></property></Properties>`)]]],
    'building blocks, custom XML and a part Word does not name': ['', [['word/glossary/document.xml', enc.encode(N)], ['customXml/item1.xml', enc.encode(`<x>${N}</x>`)], ['word/notes.xml', enc.encode(`<x>${N}</x>`)], ['_xmlsignatures/sig1.xml', enc.encode(`<x>${N}</x>`)]]],
  };
  for (const [label, [body, extra]] of Object.entries(cases)) {
    const bytes = await docx(body || p(''), extra);
    const shown = (await extract(bytes, 'a.docx')).text.includes(N);
    let held = '';
    for (const [name, read] of unzip(await scrubDocx(bytes, { entities: [] }))) if ((name + new TextDecoder().decode(await read())).includes(N)) held += ` ${name}`;
    assert.ok(shown || !held, `${label}: still in${held}, and never shown`);
  }
});

test('names that change in the copy change everywhere: styles, bookmarks and the fields that point at them', async () => {
  const bytes = await docx('<w:p><w:pPr><w:pStyle w:val="HeronLetter"/></w:pPr><w:bookmarkStart w:id="0" w:name="Heron_deal"/><w:r><w:instrText xml:space="preserve"> PAGEREF Heron_deal \\h </w:instrText></w:r><w:hyperlink w:anchor="heron_deal"/><w:bookmarkStart w:id="1" w:name="_Toc42"/><w:r><w:instrText> PAGEREF _Toc42 </w:instrText></w:r></w:p>',
    [['word/styles.xml', enc.encode(`<w:styles ${W}><w:style w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:styleId="berschrift1"><w:name w:val="heading 1"/></w:style><w:style w:styleId="HeronLetter"><w:name w:val="Heron letter"/><w:basedOn w:val="Normal"/><w:next w:val="HeronLetter"/></w:style></w:styles>`)]]);
  const parts = unzip(await scrubDocx(bytes, { entities: [] })), xml = async (n) => new TextDecoder().decode(await parts.get(n)());
  const body = await xml('word/document.xml'), styles = await xml('word/styles.xml');
  assert.match(body, /<w:pStyle w:val="Style1"\/>/);
  assert.match(body, /w:name="Mark1".* PAGEREF Mark1 \\h .*w:anchor="Mark1".*w:name="_Toc42".* PAGEREF _Toc42 /);
  assert.match(styles, /w:styleId="Style1"><w:name w:val="Style 1"\/><w:basedOn w:val="Normal"\/><w:next w:val="Style1"\/>/);
  assert.match(styles, /w:styleId="berschrift1"><w:name w:val="heading 1"/);
});

const body = async (bytes) => new TextDecoder().decode(await unzip(bytes).get('word/document.xml')());
const textOf = async (bytes) => (await extract(bytes, 'copy.docx')).text;

test('breaks, tabs and fixed hyphens inside a paragraph: the copy says what the scrubbed text says', async () => {
  const bytes = await docx('<w:p><w:r><w:t>From: Remy Guidry, Teche Consulting Group</w:t><w:br/><w:t>Date: 3 May</w:t><w:tab/><w:t>Ref</w:t><w:noBreakHyphen/><w:t>7</w:t></w:r></w:p>'
    + '<w:p><w:r><w:t>Attn: Maria</w:t><w:br/><w:t>Thibodeaux, second floor</w:t></w:r></w:p>'
    + '<w:p><w:r><w:t>Karen Baker is a baker. Baker agreed.</w:t></w:r></w:p>');
  const given = await textOf(bytes);
  assert.match(given, /Group\nDate: 3 May\tRef-7/);
  const found = [{ text: 'Remy Guidry, Teche Consulting Group', type: 'PERSON' }, { text: 'Maria\nThibodeaux', type: 'PERSON' }];
  const r = scrub(given, { found });
  const back = await textOf(await scrubDocx(bytes, r));
  assert.equal(back.trim(), r.text.replace(/\n*--- File properties ---[\s\S]*$/, '').trim());
  assert.match(back, /^From: \[PERSON_1\]\nDate: 3 May\tRef-7/);
  assert.match(back, /\[PERSON_2\], second floor/);
  assert.match(back, /is a baker\./); // left in the text, so not a reason to refuse the copy
});

test('what Word itself writes in every file is neither changed nor taken for a value', async () => {
  const styles = `<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman"/><w:color w:val="365F91"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault></w:docDefaults>`
    + '<w:latentStyles><w:lsdException w:name="List Number"/></w:latentStyles><w:style w:type="paragraph" w:styleId="ListNumber"><w:name w:val="List Number"/></w:style>'
    + '<w:style w:type="paragraph" w:styleId="TimesPartners"><w:name w:val="Times Partners"/></w:style></w:styles>';
  const settings = `<w:settings ${W}><w:compat><w:compatSetting w:name="enableOpenTypeFeatures" w:uri="http://schemas.microsoft.com/office/word" w:val="1"/></w:compat></w:settings>`;
  const make = (tag) => docx(`<w:sdt><w:sdtPr><w:tag w:val="${tag}"/></w:sdtPr><w:sdtContent><w:p><w:r><w:t>Ask Times, List and Number of the US about Type and Microsoft.</w:t></w:r></w:p></w:sdtContent></w:sdt>`,
    [['word/styles.xml', enc.encode(styles)], ['word/settings.xml', enc.encode(settings)]]);
  const found = ['Times', 'List', 'Number', 'US', 'Type', 'Microsoft'].map((text) => ({ text, type: 'ORG' }));
  const bytes = await make('Times');
  const out = await scrubDocx(bytes, scrub(await textOf(bytes), { found }));
  assert.match(await body(out), /<w:tag w:val="\[ORG_\d\]"\/>/); // a name someone gave is still replaced
  const parts = unzip(out), part = async (n) => new TextDecoder().decode(await parts.get(n)());
  const kept = await part('word/styles.xml');
  for (const s of ['w:ascii="Times New Roman"', 'w:val="365F91"', 'w:val="en-US"', 'w:lsdException w:name="List Number"', 'w:styleId="ListNumber"']) assert.ok(kept.includes(s), s);
  assert.ok(!/Times ?Partners/.test(kept), kept);
  assert.equal(await part('word/settings.xml'), settings);
});

test('edits are the places replaced, the leak gate\'s too', () => {
  const t = 'Maria Thibodeaux (Egret Energy LLC) called 504-555-0142.\nNote: maria-thibodeaux.docx, page 12\nP&G Confidential. Procter & Gamble (P&G) agreed.';
  const r = scrub(t);
  let out = '', at = 0;
  for (const e of r.edits) { out += t.slice(at, e.start) + `[${e.id}]`; at = e.end; }
  assert.equal(out + t.slice(at), r.text);
  assert.ok(!/P&G|thibodeaux/i.test(r.text), r.text);
});
