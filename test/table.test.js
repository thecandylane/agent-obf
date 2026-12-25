import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anonymizeTable, parseCsv } from '../src/node-table.js';

const people = ['Maria Thibodeaux', 'Remy Guidry', 'Claire Hebert', 'Jules Landry', 'Ana Broussard', 'Luc Fontenot', 'Ida Boudreaux', 'Paul Arceneaux', 'Rose Melancon', 'Noel Guidry', 'Eve Thibodeaux', 'Abe Hebert'];
const csv = 'Name,Email,Age,ZIP,Occupation,Wage\n' + people.map((n, i) =>
  `${n},${n.split(' ')[0].toLowerCase()}@example.com,${31 + (i * 7) % 23},${['70301', '70302', '70364', '70360'][i % 4]},${i === 3 ? 'Ship pilot' : ['Welder', 'Fitter', 'Welder', 'Clerk'][i % 4]},${(18 + i * 1.5).toFixed(2)}`).join('\n');

test('direct columns go, quasi-identifiers coarsen to k, analysis columns stay exact', () => {
  const { csv: out, report } = anonymizeTable(csv, { k: 3 });
  const [h, ...rows] = parseCsv(out);
  assert.deepEqual(h, ['Age', 'ZIP', 'Occupation', 'Wage']);
  assert.ok(!/Thibodeaux|example\.com|Ship pilot/.test(out), out);
  assert.ok(report.achievedK >= 3, JSON.stringify(report));
  const groups = new Map(); for (const r of rows) { const key = r.slice(0, 3).join('|'); groups.set(key, (groups.get(key) ?? 0) + 1); }
  assert.ok([...groups.values()].every((n) => n >= 3), out);
  // the wage column is untouched for every row that stayed
  const wages = new Set(csv.split('\n').slice(1).map((l) => l.split(',').at(-1)));
  assert.ok(rows.every((r) => wages.has(r[3])));
});

test('keepIds links rows without the names', () => {
  const { csv: out } = anonymizeTable(csv, { k: 3, keepIds: true, direct: ['Name', 'Email'] });
  assert.match(out.split('\n')[0], /^Name \(pseudonymous id\),Email \(pseudonymous id\),/);
  assert.match(out.split('\n')[1], /^R\d{4},R\d{4},/);
});

test('a free-text column with a name in a few rows is scrubbed cell by cell, not published', () => {
  const notes = people.map((_, i) => (i === 7 ? 'Called Maria Thibodeaux at 504-555-0142 about the claim' : 'no change'));
  const t = 'Age,Wage,Notes\n' + people.map((_, i) => `${31 + i},${20 + i},${notes[i]}`).join('\n');
  const { csv: out, report } = anonymizeTable(t, { k: 1 });
  assert.ok(!/Thibodeaux|555-0142/.test(out), out);
  assert.match(out, /Called \[PERSON\] at \[PHONE\] about the claim/);
  assert.deepEqual(report.scrubbedColumns, ['Notes']);
  assert.ok(!report.keptAsIs.includes('Notes'));
});

test("the user's own words are hidden in a coarsened column too, where nothing else is", () => {
  const t = 'Employer,County,Wage\n' + Array.from({ length: 12 }, (_, i) => `${i % 2 ? 'Bayou Pearl' : 'Cypress Point'},Terrebonne,${20 + i}`).join('\n');
  const { csv: out, report } = anonymizeTable(t, { k: 3, quasi: ['Employer', 'County'], direct: [], terms: 'Bayou Pearl = ORG' });
  assert.ok(!/Bayou Pearl/.test(out), out);
  assert.match(out, /\[ORG\],Terrebonne/); assert.match(out, /Cypress Point,Terrebonne/);
  assert.ok(report.achievedK >= 3);
});

test('a name from a dropped column is hidden in the notes too, whole or in part', () => {
  const t = 'Name,Account,Notes\nCarl Boudreaux,A-1-X,left word for Boudreaux\nQuy Bao,B-2-Y,saw Quy at the office about B-2-Y\nLe Thi Ngoc,C-3-Z,Ngoc paid in cash';
  const { csv: out, report } = anonymizeTable(t, { k: 1 });
  assert.equal(out, 'Notes\nleft word for [PERSON]\nsaw [PERSON] at the office about [ID]\n[PERSON] paid in cash\n');
  assert.deepEqual(report.scrubbedColumns, ['Notes']);
});

test('a quote inside a cell is a character, and a row of another width is refused, not read under the wrong headings', () => {
  const pipes = 'Name,Account,Item,Price\nxiomara quy,A-1-X,5" pipe,10\nle thi ngoc,B-2-Y,elbow,12\nquy bao,C-3-Z,6" pipe,9\n';
  assert.equal(anonymizeTable(pipes, { k: 1 }).csv, 'Item,Price\n"5"" pipe",10\nelbow,12\n"6"" pipe",9\n');
  assert.throws(() => anonymizeTable('Name,Account,Item\nLe Minh,D-4-W,pipe\nQuy, Bao,A-1-X,elbow\n', { k: 1 }), /^Error: row 3 has 4 cells and the row of headings has 3/);
  assert.equal(anonymizeTable('Name,Item\nLe Minh,pipe,\n', { k: 1 }).csv, 'Item\npipe\n'); // an empty cell too many is no harm
});

test('a table without headings, or with a title above them, shows nobody', () => {
  const bare = anonymizeTable('Maria Thibodeaux,504-555-0142,34\nCarl Hebert,504-555-0143,35\nAnna Naquin,504-555-0144,36\n', { k: 1, keepIds: true });
  assert.ok(!/Maria|Thibodeaux|555/.test(bare.csv + JSON.stringify(bare.report)), bare.csv);
  const titled = anonymizeTable('Patients of Maria Thibodeaux,,\nAge,ZIP,Charge\n31,70360,1\n31,70360,2\n', { k: 2 });
  assert.equal(titled.csv, 'Age,ZIP,Charge\n31,70360,1\n31,70360,2\n');
});

test('a heading that only may stand over people (Owner, Case) drops its column when the values bear it out', () => {
  const t = (owners) => 'Owner,Claim,Hours\n' + owners.map((o, i) => `${o},${900 + i}.50,${i}`).join('\n');
  assert.equal(anonymizeTable(t(['Maria Thibodeaux', 'Remy Guidry', 'Stone']), { k: 1 }).csv, 'Claim,Hours\n900.50,0\n901.50,1\n902.50,2\n');
  assert.match(anonymizeTable(t(['internal', 'internal', 'Stone', 'shared']), { k: 1 }).csv, /^Owner,Claim,Hours\ninternal,900\.50,0\ninternal,901\.50,1\n\[PERSON\],902\.50,2\nshared,/);
});

test('a k that says nothing is said to say nothing', () => {
  const dob = 'Name,Date of Birth (mm/dd/yyyy),Charge\nMaria Thibodeaux,02/03/1980,1\nCarl Hebert,05/06/1991,2\n';
  assert.equal(anonymizeTable(dob, { k: 2 }).csv, 'Date of Birth (mm/dd/yyyy),Charge\n*,1\n*,2\n');
  assert.match(anonymizeTable('Name,Charge\nMaria Thibodeaux,1\nCarl Hebert,2\n', { k: 2 }).report.warning, /k says nothing here/);
  assert.doesNotMatch(anonymizeTable(dob, { k: 2 }).report.warning, /k says nothing/);
});
