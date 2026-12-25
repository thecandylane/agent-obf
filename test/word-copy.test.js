// The edited Word copy, value by value: what was hidden in the text is in no part of the copy, and the copy reads as
// the scrubbed text does, however the file is put together (tracked changes, fields, boxes, pictures, headers).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrub } from '../src/node.js';
import { extract, unzip } from '../src/docs.js';
import { scrubDocx, zip } from '../src/docx-write.js';

const NS = ['w="http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'r="http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'v="urn:schemas-microsoft-com:vml', 'o="urn:schemas-microsoft-com:office:office',
  'wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing', 'a="http://schemas.openxmlformats.org/drawingml/2006/main'].map((n) => `xmlns:${n}"`).join(' ');
const CT = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>';
const p = (...r) => `<w:p>${r.map((t) => (t[0] === '<' ? t : `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`)).join('')}</w:p>`;
const del = (t) => `<w:del w:id="1" w:author="A"><w:r><w:delText xml:space="preserve">${t}</w:delText></w:r></w:del>`;
const box = (...ps) => `<w:r><w:pict><v:shape id="s1" type="#_x0000_t202"><v:textbox><w:txbxContent>${ps.join('')}</w:txbxContent></v:textbox></v:shape></w:pict></w:r>`;
const part = (tag, body) => `<w:${tag} ${NS}>${body}</w:${tag}>`;
// a picture or drawn text box, with the numbers and words Word keeps for its place
const at = (inside, x = '<wp:posOffset>438150</wp:posOffset>') => `<w:r><w:drawing><wp:anchor><wp:positionH relativeFrom="column">${x}</wp:positionH><wp:docPr id="1" name="Picture 1"/>${inside}</wp:anchor></w:drawing></w:r>`;
const PIC = at('', '<wp:align>right</wp:align>');
const rels = (...r) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${r.join('')}</Relationships>`;
const IMG = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image', png = new Uint8Array([137, 80, 78, 71]);
const row = (...c) => `<w:tr>${c.map((t) => `<w:tc>${p(t)}</w:tc>`).join('')}</w:tr>`;
const field = (code, v) => `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>${v}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
const OLE = '<w:r><w:object><o:OLEObject Type="Link" ProgID="Excel.Sheet.12"><o:LinkType>Picture</o:LinkType><o:LockedField>false</o:LockedField></o:OLEObject></w:object></w:r>';
const sty = (id, name) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/></w:style>`;
const table = (...rows) => `<w:tbl>${rows.join('')}</w:tbl>`;

async function edited(body, { parts = {}, terms } = {}) {
  const all = { '[Content_Types].xml': CT, 'word/document.xml': part('document', `<w:body>${body}</w:body>`), ...parts };
  const file = await zip(Object.entries(all).map(([n, s]) => [n, typeof s === 'string' ? new TextEncoder().encode(s) : s]));
  const r = scrub((await extract(file, 'a.docx')).text, { terms });
  const copy = await scrubDocx(file, r), xml = {};
  for (const [n, read] of unzip(copy)) xml[n] = new TextDecoder().decode(await read());
  return { r, xml, text: (await extract(copy, 'b.docx')).text };
}
// without what the copy drops on purpose (deleted words, authors' names, where a link went) and without empty lines,
// since the second paragraph of a value of two stays in the copy, empty
const kept = (s) => s.replace(/\n*--- File properties ---[^]*$/, '').replace(/\n*--- Links ---\n#$/, '').replace(/^\[deleted: .*\]$/gm, '').replace(/\n+/g, '\n').trim();
const check = async (label, body, gone, opts) => {
  const { r, xml, text } = await edited(body, opts);
  for (const [n, s] of Object.entries(xml)) for (const v of gone) assert.ok(!`${n}\n${s}`.includes(v), `${label}: ${v} is still in ${n}`);
  assert.equal(kept(text), kept(r.text), label);
  return { r, xml, text };
};

test('a value of two lines goes as a whole when something stands inside it', async () => {
  await check('a street number corrected', p('Please write to') + p(del('14'), '12 Quay Street') + p('Boston, MA 02110'), ['12 Quay Street', '02110']);
  await check('a zip code corrected', p('Please write to') + p('12 Quay Street') + p('Boston, MA ', del('02108'), '02110'), ['12 Quay Street', 'Boston, MA', '02108', '02110']);
  await check('a floating picture in the street line', p('Please write to') + p('12 Quay Street', PIC) + p('Boston, MA 02110'), ['12 Quay Street', '02110']);
  await check('cells of a table', table(`<w:tr><w:tc>${p(del('SSN '), '412-55-8890')}</w:tc><w:tc>${p('12 Quay Street')}</w:tc><w:tc>${p('Boston, MA 02110')}</w:tc></w:tr>`), ['412-55-8890', '12 Quay Street', '02110']);
  await check('a header', p('Terms.'), ['12 Quay Street', '02110'], { parts: { 'word/header1.xml': part('hdr', p(del('Office: '), '12 Quay Street') + p('Boston, MA 02110')) } });
  await check('a text box', p('Social Security number: 412-55-8890 ', box(p('12 Quay Street'), p('Boston, MA 02110'))), ['412-55-8890', '12 Quay Street', '02110']);
  await check('a drawn text box, kept twice in the file', p('Please reply to the address below. ', at(`<w:txbxContent>${p('12 Quay Street')}${p('Boston, MA 02110')}</w:txbxContent>`), box(p('12 Quay Street'), p('Boston, MA 02110'))), ['12 Quay Street', '02110']);
});

test('line ends between the elements of the file make no difference', async () => {
  const lines = ['Please write to', '(985) 555-0142', '12 Quay Street', 'Boston, MA 02110', 'Her number is (985) 555-0142.'].map((t) => p(t));
  const [lf, crlf] = await Promise.all(['\n', '\r\n'].map((nl) => check('line ends', nl + lines.join(nl) + nl, ['555-0142', '12 Quay Street', '02110'])));
  assert.equal(kept(crlf.text), kept(lf.text));
});

test('a value is found though its label, a picture or a field stands next to it', async () => {
  await check('picture before', p(PIC, 'Karen Baker signed the lease.'), ['Karen Baker']);
  await check('picture after', p('Her number is 412-55-8890', PIC), ['412-55-8890']);
  await check('picture with offsets', p(at(''), '412-55-8890 is the number on file.'), ['412-55-8890']);
  await check('linked object', p(OLE, 'Karen Baker signed.'), ['Karen Baker']);
  await check('form field', p('Date of birth: ', field('FORMTEXT', '3/14/1985')), ['3/14/1985']);
  await check('merge field', p('Employee ID: ', field('MERGEFIELD F1 \\* MERGEFORMAT', '1440')), ['1440']);
  await check('corrected', p('Date of birth: ', del('3/13/1985'), '3/14/1985'), ['3/13/1985', '3/14/1985']);
  await check('CDATA', p('<w:r><w:t><![CDATA[Signed by Olive Marchetti, SSN 412-55-8890.]]></w:t></w:r>') + p('Terms follow.'), ['Olive Marchetti', '412-55-8890']);
  await check('after a fixed hyphen', p('Write to ', '<w:r><w:noBreakHyphen/></w:r>', 'maria.thibodeaux@quaymail.example today'), ['quaymail']);
  await check('two headers', p('Terms.'), ['412-55-8890', '12 Quay Street', '02110'], { parts: { 'word/header1.xml': part('hdr', p('412-55-8890') + p('12 Quay Street') + p('Boston, MA 02110')), 'word/header2.xml': part('hdr', p('12 Quay Street') + p('Boston, MA 02110') + p('see page 3')) } });
});

test('a value also goes from the places a reader never sees', async () => {
  const picture = (file, extra = {}) => ({ parts: { [`word/media/${file}`]: png, 'word/_rels/document.xml.rels': rels(`<Relationship Id="rId1" Type="${IMG}" Target="media/${file}"/>`) }, ...extra });
  await check('date picker', p('Date of birth: 3/14/1985') + `<w:sdt><w:sdtPr><w:date w:fullDate="1985-03-14T00:00:00Z"/></w:sdtPr><w:sdtContent>${p('3/14/1985')}</w:sdtContent></w:sdt>`, ['3/14/1985', '1985-03-14']);
  await check('picture named after a client', p('Heron pays monthly.'), ['Heron', 'heron'], picture('heron-logo.png', { terms: 'Heron = ORG' }));
  await check('a listed name the text never shows', p('Terms follow.'), ['heron-quay'], picture('heron-quay.png', { terms: 'Heron Quay = ORG' }));
  await check('picture named after a person', p('Terms follow.'), ['olive-marchetti'], picture('olive-marchetti-passport.png'));
  await check('link to a file', p('Terms follow.'), ['omarchetti'], { parts: { 'word/_rels/document.xml.rels': rels(`<Relationship Id="rId1" Type="${IMG}" Target = "file:///C:/Users/omarchetti/scan.png" TargetMode="External"/>`) } });
  await check('theme font', p('Heron Quay signed.'), ['Heron Quay'], { terms: 'Heron Quay = ORG', parts: { 'word/theme/theme1.xml': '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="x"><a:font script="Cyrl" typeface="Heron Quay Sans"/></a:theme>' } });
  await check('properties', p('Terms follow.'), ['Bram Oduya', 'Heron matter'], { parts: { 'docProps/core.xml': '<coreProperties xmlns="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"><lastModifiedBy>Bram Oduya</lastModifiedBy><keywords>Heron matter</keywords></coreProperties>' } });
  await check('own property', p('Terms follow.'), ['Olive Marchetti'], { parts: { 'docProps/custom.xml': '<op:Properties xmlns:op="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><op:property pid="2" name="Client"><vt:lpwstr>Olive Marchetti</vt:lpwstr></op:property></op:Properties>' } });
  await check('author in single quotes', p('Terms follow.') + table(`<w:tr><w:tc><w:tcPr><w:cellIns w:id="4" w:author='Olive Marchetti'/></w:tcPr>${p('x')}</w:tc></w:tr>`), ['Olive Marchetti']);
  await check('signature line', p('Terms follow.', '<w:r><w:pict><v:shape><o:signatureline o:suggestedsigner="Olive Marchetti" o:suggestedsigneremail="olive@quaymail.example"/></v:shape></w:pict></w:r>'), ['Olive Marchetti', 'olive@quaymail.example']);
  await check('Header1.xml with a capital', p('Terms follow.'), ['Bram Oduya'], { parts: { 'word/Header1.xml': part('hdr', p('Draft of Bram Oduya')) } });
});

test('what only looks like a value stays: measures, bookmarks, styles, printer settings', async () => {
  const a = await check('measures', p('Employee ID: 1440') + '<w:sectPr><w:pgMar w:top="1440" w:right="1440"/></w:sectPr>', []);
  assert.match(a.xml['word/document.xml'], /<w:pgMar w:top="1440" w:right="1440"\/>/);
  assert.match(a.text, /\[ACCOUNT_1\]/);
  await check('a person called Mark and a bookmark', p('Mark Ellison signed. Mark agreed.', '<w:bookmarkStart w:id="0" w:name="Exhibit_list"/><w:bookmarkEnd w:id="0"/>'), ['Ellison']);
  await check('a client called ORG', p('ORG signed with Karen Baker.') + p('Paid by ', del('x'), 'Karen Baker for ORG and Heron'), ['Karen Baker', 'Heron'], { terms: 'ORG = ORG\nHeron = ORG' });
  const { xml } = await check('styles', p('x'), [], { parts: { 'word/styles.xml': part('styles', sty('Style1', 'heading 1') + sty('Clause', 'Clause Text')) } });
  const ids = [...xml['word/styles.xml'].matchAll(/w:styleId="([^"]*)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, 2, `two styles share an id: ${ids}`);
  const settings = 'printerSettings/printerSettings1.bin';
  const b = await check('printer settings', p('Terms follow.') + '<w:sectPr><w:printerSettings r:id="rId7"/></w:sectPr>', [], { parts: { 'word/_rels/document.xml.rels': rels(`<Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/printerSettings" Target="${settings}"/>`), [`word/${settings}`]: png } });
  assert.equal(/r:id="rId7"/.test(b.xml['word/document.xml']), /rId7/.test(b.xml['word/_rels/document.xml.rels'] ?? ''), 'a relationship is named that the file does not have');
});

test('the format\'s own words stay as they are: a copy Word cannot open is no copy', async () => {
  const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  // a hidden word that is also the name of a part: the package still leads to the document
  const a = await check('document', p('The document follows.'), [], { terms: 'document = ORG', parts: { '_rels/.rels': rels(`<Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/>`) } });
  assert.match(a.xml['_rels/.rels'], /Target="word\/document\.xml"/);
  // people and firms called what the markup, a theme or a photo's color profile says: no reason to refuse the copy
  const markup = p('<w:bookmarkStart w:id="0" w:name="_GoBack"/><w:bookmarkEnd w:id="0"/>', 'Signed today.') + '<w:sectPr><w:type w:val="nextPage"/><w:pgNumType w:fmt="upperRoman"/></w:sectPr>';
  const styles = part('styles', '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi" w:eastAsiaTheme="minorEastAsia"/></w:rPr></w:rPrDefault></w:docDefaults>');
  for (const who of ['Roman Guidry', 'Asia Fields', 'Olive Page', 'Karen Back'])
    await check(who, p(`${who} called. ${who.split(' ')[0]} and ${who.split(' ')[1]} agreed.`) + markup, [who], { terms: `${who} = PERSON\n${who.split(' ').join(' = PERSON\n')} = PERSON`, parts: { 'word/styles.xml': styles } });
  await check('Microsoft', p('Microsoft Azure called.'), ['Microsoft Azure'], { terms: 'Microsoft Azure = ORG', parts: { 'word/theme/theme1.xml': '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="x"><a:ext uri="{05A4C25C-085E-4340-85A3-A5531E510DB2}"><thm15:themeFamily xmlns:thm15="http://schemas.microsoft.com/office/thememl/2012/main" xmlns="" name="Office"/></a:ext></a:theme>' } });
  await check('Hewlett-Packard', p('Hewlett-Packard called.', PIC), [], { terms: 'Hewlett-Packard = ORG', parts: { 'word/media/image1.png': new Uint8Array([...png, ...new TextEncoder().encode('Copyright (c) 1998 Hewlett-Packard Company')]) } });
  await check('Ada in an id drawn at random', p('Ada called.') + p('Signed.', `<w:r><w:drawing><wp:inline><wp:docPr id="1" name="x"/><a:graphic><a:ext uri="{28A0092B-C50C-407E-A947-70E740481C1C}"><x:id xmlns:x="${REL}" val="{0ADA4C25-ADA0-4340-ADA3-A5531E51ADA2}"/></a:ext></a:graphic></wp:inline></w:drawing></w:r>`), ['Ada called'], { terms: 'Ada = PERSON' });
  // a setting is never rewritten; if it is a word that was hidden there is no copy, and the message names the placeholder
  for (const [word, body] of [['paragraph', p('One paragraph.')], ['right', p('All right.', PIC)]])
    await assert.rejects(edited(body, { terms: `${word} = ORG`, parts: { 'word/styles.xml': part('styles', sty('Clause', 'Clause Text')) } }), (e) => e.message.includes('still held 1 value(s) (ORG_1)') && !e.message.includes(word));
  // a property that held a number holds text once the number is hidden
  const custom = (v) => `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><property pid="2" name="Matter">${v}</property><property pid="3" name="Pages"><vt:i4>12</vt:i4></property></Properties>`;
  const c = await check('number as a property', p('Employee ID: 48213377'), ['48213377'], { parts: { 'docProps/custom.xml': custom('<vt:i4>48213377</vt:i4>') } });
  assert.match(c.xml['docProps/custom.xml'], /<vt:lpwstr>\[ACCOUNT_1\]<\/vt:lpwstr>.*<vt:i4>12<\/vt:i4>/);
  // every link in the document still leads somewhere: a picture that links to a bookmark, and pictures of any type or folder
  const d = await check('links', p('Terms follow.', '<w:bookmarkStart w:id="0" w:name="Heron_terms"/><w:bookmarkEnd w:id="0"/>'), ['Heron_terms', 'Olive Marchetti'], { parts: {
    'word/_rels/document.xml.rels': rels(`<Relationship Id="rId1" Type="${REL}/hyperlink" Target="#Heron_terms"/>`, `<Relationship Id="rId2" Type="${IMG}" Target="media/image1.pdf"/>`, `<Relationship Id="rId3" Type="${IMG}" Target="../media/uid7.jpeg"/>`),
    'word/media/image1.pdf': '%PDF-1.7 Olive Marchetti', 'media/uid7.jpeg': png } });
  const to = [...d.xml['word/_rels/document.xml.rels'].matchAll(/Id="(\w+)"[^<>]*Target="([^"]*)"/g)].map((m) => m[2]);
  assert.equal(to[0], `#${d.xml['word/document.xml'].match(/w:bookmarkStart[^<>]*w:name="(\w+)"/)[1]}`);
  assert.equal(d.xml[`word/${to[1]}`], '', 'a picture that cannot be read is copied empty');
  assert.ok(d.xml[to[2].slice(1)], `no ${to[2]} in the copy`);
  // a chart of the newer kinds (waterfall, treemap) names its workbook too; the workbook is not copied, so the link goes
  const cx = await check('a newer chart', p('Terms follow.'), [], { parts: {
    'word/charts/chart1.xml': `<cx:chartSpace xmlns:cx="http://schemas.microsoft.com/office/drawing/2014/chartex" xmlns:r="${REL}"><cx:chartData><cx:externalData r:id="rId1" cx:autoUpdate="0"/><cx:data id="0"/></cx:chartData></cx:chartSpace>`,
    'word/charts/_rels/chart1.xml.rels': rels(`<Relationship Id="rId1" Type="${REL}/package" Target="../embeddings/Book1.xlsx"/>`), 'word/embeddings/Book1.xlsx': 'PK' } });
  assert.doesNotMatch(cx.xml['word/charts/chart1.xml'], /externalData|r:id/);
});
