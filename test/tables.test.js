// Tables: the names, numbers and dates in them are hidden, the headings and plain cells stay, and it makes no
// difference whether the table came from Word, PowerPoint, Excel, a web page, a CSV file, Markdown or tabs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrub, restore } from '../src/node.js';
import { extract } from '../src/docs.js';
import { scrubDocx, zip } from '../src/docx-write.js';

const enc = (s) => new TextEncoder().encode(s);
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const CT = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>';
const wp = (t) => `<w:p><w:r><w:t xml:space="preserve">${esc(t)}</w:t></w:r></w:p>`, ap = (t) => `<a:p><a:r><a:t>${esc(t)}</a:t></a:r></a:p>`;
// a cell is text, a list of paragraphs, or { span, t }
const cell = (c) => (Array.isArray(c) ? { ps: c } : typeof c === 'object' ? { ps: [].concat(c.t), span: c.span } : { ps: [c] });
const wordTable = (rows) => `<w:tbl><w:tblPr/><w:tblGrid/>${rows.map((r) => `<w:tr>${r.map((x) => { const c = cell(x); return `<w:tc><w:tcPr>${c.span ? `<w:gridSpan w:val="${c.span}"/>` : ''}</w:tcPr>${c.ps.map(wp).join('')}</w:tc>`; }).join('')}</w:tr>`).join('')}</w:tbl>`;
const slideTable = (rows) => `<a:tbl><a:tblPr/><a:tblGrid/>${rows.map((r) => `<a:tr h="1">${r.map((x) => { const c = cell(x); return `<a:tc${c.span ? ` gridSpan="${c.span}"` : ''}><a:txBody>${c.ps.map(ap).join('')}</a:txBody></a:tc>${'<a:tc hMerge="1"><a:txBody><a:p/></a:txBody></a:tc>'.repeat((c.span ?? 1) - 1)}`; }).join('')}</a:tr>`).join('')}</a:tbl>`;
const word = (body) => zip([['[Content_Types].xml', enc(CT)], ['word/document.xml', enc(`<w:document ${W}><w:body>${body}</w:body></w:document>`)]]);
const slides = (body) => zip([['ppt/presentation.xml', enc('<p:presentation/>')], ['ppt/slides/slide1.xml', enc(`<p:sld ${A}>${body}</p:sld>`)]]);
const flat = (rows) => rows.map((r) => r.flatMap((x) => { const c = cell(x); return [c.ps.join(' '), ...Array((c.span ?? 1) - 1).fill('')]; }));
const plain = (s) => s.replace(/[\s|]+/g, ' ').trim();
const check = (text, hide, stay, label) => {
  const r = scrub(text);
  assert.deepEqual({ left: hide.filter((v) => r.text.includes(v)), lost: stay.filter((v) => !r.text.includes(v)) }, { left: [], lost: [] }, `${label}\n${r.text}`);
  assert.equal(restore(r.text, r.key), text, label);
  return r;
};

// [what it is, the rows, what must be gone, what must stay]
const TABLES = [
  ['list', [['Client', 'Account number', 'Date of birth'], ['Zorvane Kluxt', '44719203', '3/14/1985'], ['Ophrys Dentine', '44719204', '7/2/1979']], ['Zorvane', 'Kluxt', '44719203', '3/14/1985', 'Ophrys', 'Dentine', '7/2/1979'], ['Client', 'Account number', 'Date of birth']],
  ['list with other columns', [['Client', 'SKU', 'Qty', 'Jurisdiction'], ['Zorvane Kluxt', 'AB-2', '14', 'Texas'], ['Ophrys Dentine', 'AB-9', '3', 'Ohio']], ['Zorvane', 'Ophrys', 'Dentine'], ['SKU', 'Qty', 'Jurisdiction', '14', 'Texas', 'Ohio']],
  ['title row', [[{ span: 3, t: 'Schedule A' }], ['Client', 'Account number', 'Status'], ['Zorvane Kluxt', '44719203', 'Active'], ['Ophrys Dentine', '44719204', 'Closed']], ['Zorvane', '44719203', 'Ophrys', '44719204'], ['Schedule A', 'Status', 'Active', 'Closed']],
  ['total row', [['Client', 'Date', 'Amount'], ['Zorvane Kluxt', '3 May', '$120.00'], [{ span: 2, t: 'Subtotal' }, '$120.00'], ['Ophrys Dentine', '4 May', '$80.00'], [{ span: 2, t: 'Total' }, '$200.00']], ['Zorvane', 'Ophrys'], ['Subtotal', 'Total', '$200.00', '$80.00']],
  ['jobs under titles', [['Name', 'Title', 'Department'], ['Zorvane Kluxt', 'Director', 'Sales'], ['Ophrys Dentine', 'Manager', 'Finance'], ['Quenby Arkle', 'Partner', 'Tax']], ['Zorvane', 'Ophrys', 'Dentine', 'Quenby', 'Arkle'], ['Director', 'Manager', 'Partner', 'Sales', 'Finance', 'Title', 'Department']],
  ['a job is the only label', [['Lawyer', 'Hours', 'Rate'], ['Zorvane Kluxt', '12.5', '$400'], ['Ophrys Dentine', '3.0', '$350']], ['Zorvane', 'Ophrys', 'Dentine'], ['Lawyer', 'Hours', 'Rate', '12.5']],
  ['label sheet', [['Client', 'Zorvane Kluxt'], ['Account number', '44719203'], ['Date of birth', '3/14/1985'], ['Matter', 'Harvest'], ['Fee', '4,200']], ['Zorvane', 'Kluxt', '44719203', '3/14/1985'], ['Client', 'Account number', 'Date of birth', 'Matter', 'Fee', '4,200']],
  ['small label sheet', [['Client', 'Zorvane Kluxt'], ['Matter', 'Harvest'], ['Fee', '4,200']], ['Zorvane', 'Kluxt'], ['Client', 'Matter', 'Fee', '4,200']],
  ['label sheet, DOB last', [['Matter', 'Harvest'], ['Fee', '4,200'], ['Date of birth', '3/14/1985']], ['3/14/1985'], ['Matter', 'Fee', '4,200']],
  ['pairs, four columns', [['Client', 'Zorvane Kluxt', 'Date', '3 May 2024'], ['Matter', 'Harvest', 'Fee', '4,200'], ['Account number', '44719203', 'Currency', 'USD']], ['Zorvane', 'Kluxt', '44719203'], ['Client', 'Matter', 'Fee', '4,200', 'Currency', 'USD']],
  ['pairs, four columns, short', [['Client', 'Zorvane Kluxt', 'Date', '3 May 2024'], ['Matter', 'Harvest', 'Fee', '4,200']], ['Zorvane', 'Kluxt'], ['Client', 'Matter', 'Fee', '4,200']],
  ['roles down the side', [['Role', 'Name', 'Date of birth'], ['Insured', 'Zorvane Kluxt', '3/14/1985'], ['Owner', 'Ophrys Dentine', '7/2/1979'], ['Beneficiary', 'Quenby Arkle', '1/9/2004']], ['Zorvane', '3/14/1985', 'Ophrys', '7/2/1979', 'Quenby', '1/9/2004'], ['Role', 'Name', 'Date of birth', 'Insured', 'Owner', 'Beneficiary']],
  ['parties down the side', [['Party', 'Name', 'Address'], ['Landlord', 'Zorvane Kluxt', '12 Quay Street'], ['Tenant', 'Ophrys Dentine', '9 Mill Lane']], ['Zorvane', 'Ophrys', 'Dentine', '12 Quay Street', '9 Mill Lane'], ['Party', 'Name', 'Address', 'Landlord', 'Tenant']],
  ['people across', [['Name', 'Zorvane Kluxt', 'Ophrys Dentine'], ['Date of birth', '3/14/1985', '7/2/1979'], ['Employee ID', '1440', '1441']], ['Zorvane', 'Ophrys', '3/14/1985', '7/2/1979', '1440', '1441'], ['Name', 'Date of birth', 'Employee ID']],
  ['form with a list in it', [['Client', { span: 3, t: 'Zorvane Kluxt' }], ['Account number', '44719203', 'Fee', '4,200'], ['Dependent', 'Date of birth', 'Relationship', 'SSN'], ['Ophrys Dentine', '7/2/1979', 'Spouse', '412558890'], ['Quenby Arkle', '1/9/2004', 'Child', '412558891']], ['Zorvane', '44719203', 'Ophrys', '7/2/1979', '412558890', 'Quenby', '1/9/2004', '412558891'], ['Client', 'Fee', '4,200', 'Spouse', 'Child', 'Relationship']],
  ['form with a list, then labels', [['Client', { span: 3, t: 'Zorvane Kluxt' }], ['Name', 'Date of birth', 'Relationship', 'Share'], ['Ophrys Dentine', '7/2/1979', 'Spouse', '50%'], ['Quenby Arkle', '1/9/2004', 'Child', '50%'], ['Account number', '44719203', 'Fee', '4,200'], ['Employee ID', '1440', 'Term', '2 years']], ['Zorvane', 'Ophrys', '7/2/1979', 'Quenby', '1/9/2004', '44719203', '1440'], ['Spouse', 'Child', '50%', 'Fee', '4,200', '2 years']],
  ['cells of two lines', [['Client', 'Address', 'Contact'], ['Zorvane LLC', ['12 Quay Street', 'Boston, MA 02110'], ['Ophrys Dentine', '(985) 555-0142']], ['Kluxt Ltd', ['9 Mill Lane', 'Salem, MA 01970'], ['Quenby Arkle', '(985) 555-0143']]], ['Zorvane', 'Kluxt', '12 Quay Street', '02110', 'Ophrys', '555-0142', '9 Mill Lane', '01970', 'Quenby', '555-0143'], ['Client', 'Address', 'Contact']],
  ['one column', [['Client'], ['Zorvane Kluxt'], ['Ophrys Dentine'], ['Quenby Arkle']], ['Zorvane', 'Ophrys', 'Dentine', 'Quenby'], ['Client']],
  ['signatures', [['LANDLORD', 'TENANT'], ['By: ______', 'By: ______'], ['Name: Zorvane Kluxt', 'Name: Ophrys Dentine'], ['Title: Director', 'Title: Owner']], ['Zorvane', 'Ophrys', 'Dentine'], ['LANDLORD', 'TENANT', 'Name', 'Title']],
  ['two headings deep', [['', { span: 2, t: 'Contact' }], ['Client', 'Name', 'Phone'], ['Zorvane LLC', 'Ophrys Dentine', '985-555-0142'], ['Kluxt Ltd', 'Quenby Arkle', '985-555-0143']], ['Zorvane', 'Ophrys', '555-0142', 'Kluxt', 'Quenby', '555-0143'], ['Client', 'Name', 'Phone']],
  ['no labels', [['Quarter', 'Revenue', 'Change'], ['Q1', '4.2M', '3%'], ['Q2', '4.4M', '5%']], [], ['Quarter', 'Revenue', 'Change', 'Q1', '4.2M', '3%', 'Q2']],
  ['words under a loose label', [['Client satisfaction', 'Employee count', 'Vendor risk'], ['95%', '120', 'Low'], ['91%', '118', 'High']], [], ['Client satisfaction', 'Employee count', 'Vendor risk', '95%', '120', 'Low', 'High']],
  ['prose in cells', [['Clause', 'Client', 'Comment'], ['4.1', 'Zorvane Kluxt', 'The fee is due in 30 days, and late payment bears interest.'], ['4.2', 'Ophrys Dentine', 'The term is two years.']], ['Zorvane', 'Ophrys', 'Dentine'], ['The fee is due in 30 days, and late payment bears interest.', 'The term is two years.', 'Clause', 'Comment']],
  ['numbered rows', [['No.', 'Client', 'Matter', 'Fee'], ['1', 'Zorvane Kluxt', 'Lease', '4,200'], ['2', 'Ophrys Dentine', 'Will', '900']], ['Zorvane', 'Ophrys', 'Dentine'], ['No.', 'Client', 'Matter', 'Fee', 'Lease', 'Will', '4,200']],
  ['empty cells', [['Client', 'Account number', 'Note'], ['Zorvane Kluxt', '', 'new'], ['', '44719204', ''], ['Ophrys Dentine', '44719205', 'closed']], ['Zorvane', '44719204', 'Ophrys', '44719205'], ['new', 'closed', 'Note']],
  ['user names and passwords', [['System', 'Username', 'Password'], ['Payroll', 'zkluxt', 'Harbor-Moss-14'], ['Mail', 'odentine', 'Quay!Fern9']], ['zkluxt', 'Harbor-Moss-14', 'odentine', 'Quay!Fern9'], ['System', 'Username', 'Password', 'Payroll', 'Mail']],
  ['party letterhead (layout)', [[['Teche Marine LLC', '12 Quay Street', 'Boston, MA 02110'], ['Invoice 4471', '3 May 2024']]], ['Teche Marine', '12 Quay Street'], ['Invoice']],
];

for (const [label, rows, hide, stay] of TABLES) test(`a table, ${label}: Word, its edited copy, PowerPoint, Markdown and tabs`, async () => {
  const file = await word(wp('Terms follow.') + wordTable(rows) + wp('End of the list.'));
  const r = check((await extract(file, 'a.docx')).text, hide, stay, 'word');
  const copy = (await extract(await scrubDocx(file, r), 'b.docx')).text;
  assert.equal(plain(copy), plain(r.text), 'the edited copy reads otherwise than the scrubbed text');
  check((await extract(await slides(ap('Terms follow.') + slideTable(rows) + ap('End of the list.')), 'a.pptx')).text, hide, stay, 'powerpoint');
  const f = flat(rows), lines = (row) => `Terms follow.\n\n${f.map(row).join('\n')}\n\nEnd of the list.`;
  if (f[0].length < 2) return;
  check(lines((c, i) => `| ${c.join(' | ')} |${i ? '' : `\n|${' --- |'.repeat(c.length)}`}`), hide, stay, 'markdown');
  check(lines((c) => c.join('\t')), hide, stay, 'tabs');
});

const xlsx = (rows) => zip([['xl/workbook.xml', enc('<workbook xmlns:r="r"><sheets><sheet name="Clients" sheetId="1" r:id="rId1"/></sheets></workbook>')],
  ['xl/_rels/workbook.xml.rels', enc('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>')],
  ['xl/worksheets/sheet1.xml', enc(`<worksheet><sheetData>${rows.map((r, i) => `<row r="${i + 1}">${r.map((c, k) => (c === '' ? '' : `<c r="${String.fromCharCode(65 + k)}${i + 1}" t="inlineStr"><is><t>${esc(c)}</t></is></c>`)).join('')}</row>`).join('')}</sheetData></worksheet>`)]]);
const html = (rows, nl) => `<html><body><p>Terms follow.</p><table>${nl}${rows.map((r, i) => `<tr>${nl}${r.map((c) => (i ? `<td>${esc(c).replace(/\n/g, '<br>')}</td>` : `<th>${esc(c)}</th>`)).join(nl)}${nl}</tr>`).join(nl)}</table></body></html>`;
const csv = (rows, trim) => rows.map((r) => { const l = r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)); while (trim && l.length && !l.at(-1)) l.pop(); return l.join(','); }).join('\n');
const SHEETS = [
  ['plain', [['Client', 'Account number', 'Note'], ['Zorvane Kluxt', '44719203', 'new'], ['Ophrys Dentine', '44719204', 'closed'], ['Quenby Arkle', '44719205', 'open']]],
  ['last cell empty', [['Client', 'Account number', 'Note'], ['Zorvane Kluxt', '44719203', ''], ['Ophrys Dentine', '44719204', 'closed'], ['Quenby Arkle', '44719205', '']]],
  ['cell with a line break', [['Client', 'Account number', 'Note'], ['Zorvane Kluxt', '44719203', 'called twice\nno answer'], ['Ophrys Dentine', '44719204', 'closed'], ['Quenby Arkle', '44719205', 'open']]],
  ['cell with an empty line', [['Client', 'Account number', 'Note'], ['Zorvane Kluxt', '44719203', 'called twice\n\nno answer, "try again"'], ['Ophrys Dentine', '44719204', 'closed'], ['Quenby Arkle', '44719205', 'open']]],
  ['title above', [['Client list', '', ''], ['Client', 'Account number', 'Note'], ['Zorvane Kluxt', '44719203', 'new'], ['Ophrys Dentine', '44719204', 'closed'], ['Quenby Arkle', '44719205', 'open']]],
  ['two titles, gap', [['Client list', '', ''], ['As of 3 May 2024', '', ''], ['', '', ''], ['Client', 'Account number', 'Note'], ['Zorvane Kluxt', '44719203', 'new'], ['Ophrys Dentine', '44719204', 'closed'], ['Quenby Arkle', '44719205', 'open']]],
];

test('a sheet: Excel, CSV and web page, with titles, gaps, short rows and cells of several lines', async () => {
  for (const [label, rows] of SHEETS) for (const [kind, file] of Object.entries({
    'a.xlsx': await xlsx(rows), 'a.csv': enc(csv(rows)), 'short rows.csv': enc(csv(rows, true)), 'semicolons.csv': enc(csv(rows).replace(/,/g, ';')), 'one line.html': enc(html(rows, '')), 'a.html': enc(html(rows, '\n')),
  })) check((await extract(file, kind)).text, ['Zorvane', '44719203', 'Ophrys', 'Dentine', '44719204', 'Quenby', '44719205'], ['Client', 'Account number', 'Note', 'closed'], `${label}, ${kind}`);
});
