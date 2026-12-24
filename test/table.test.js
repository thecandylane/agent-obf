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
