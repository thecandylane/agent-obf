// Tables and sheets of labels and values, in the shapes they are pasted or read in: tabs, wide blanks,
// commas, pipes, JSON and XML. What stands under a heading or beside a label is its value, and nothing else is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrub } from '../src/node.js';

// [text, what must be hidden, what must stay]
const check = (cases) => {
  for (const [t, gone, stay] of cases) {
    const out = scrub(t).text;
    for (const g of gone) assert.ok(!out.includes(g), `${g} is visible: ${out}`);
    for (const s of stay) assert.ok(out.includes(s), `${s} is hidden: ${out}`);
  }
};
const SEPARATORS = { tabs: '\t', commas: ',', semicolons: ';', pipes: ' | ' };
const table = (rows, sep) => rows.map((r) => r.join(sep)).join('\n');
const aligned = (rows) => { const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)) + 3); return rows.map((r) => r.map((c, i) => c.padEnd(w[i])).join('').trimEnd()).join('\n'); };
const markdown = ([head, ...rows]) => [head, head.map(() => '---'), ...rows].map((r) => `| ${r.join(' | ')} |`).join('\n');
const shapes = (rows) => [...Object.values(SEPARATORS).map((s) => table(rows, s)), aligned(rows), markdown(rows)];

test('single words under a heading, in every shape', () => {
  const rows = [['Client', 'Lawyer', 'Status'], ['Heron', 'Boone', 'Open'], ['Quarry', 'Stone', 'Closed'], ['Harvest', 'Fields', 'Open']];
  check(shapes(rows).map((t) => [t, ['Heron', 'Boone', 'Quarry', 'Stone', 'Harvest', 'Fields'], ['Client', 'Status', 'Open', 'Closed']]));
  // columns two blanks apart
  check([['Name    Owner  Fee\nHeron   Boone  900\nQuarry  Stone  800', ['Heron', 'Boone', 'Quarry', 'Stone'], ['Name', '900', '800']]]);
});

test('surnames that are also labels or ordinary words', () => {
  for (const w of ['Price', 'Bill', 'Page', 'Banks', 'Rich', 'Young']) {
    check([[`Client\tStatus\tFee\nHeron Quay\tActive\t900\n${w}\tActive\t800\nTeche Marine\tClosed\t700`, [w, 'Heron', 'Teche'], ['Active', 'Closed', '900', '800', '700']]]);
  }
});

test('names, birth dates and numbers under their headings', () => {
  const rows = [['Name', 'Date of birth', 'SSN'], ['Heron Quay', '03/04/1981', '412-55-8890'], ['J Boone', '05/06/1990', '412-55-8891']];
  check(shapes(rows).map((t) => [t, ['Heron', 'Boone', '1981', '1990', '8890', '8891'], ['Name', 'Date of birth', 'SSN']]));
});

test('a column of teams beside a column of names', () => {
  const rows = [['Name', 'Team'], ['Maria Thibodeaux', 'Marketing'], ['Remy Guidry', 'Design'], ['Egret Energy LLC', 'Advertising']];
  check(shapes(rows).map((t) => [t, ['Maria', 'Thibodeaux', 'Remy', 'Guidry', 'Egret'], ['Marketing', 'Design', 'Advertising']]));
  // Names in neighbouring cells are two values, not one.
  assert.ok(Object.values(scrub(table(rows, '\t')).key.map).includes('Maria Thibodeaux'));
});

test('a sheet of labels and values', () => {
  const rows = [['Name', 'Heron Quay'], ['Client', 'Boone'], ['Date of birth', '03/04/1981'], ['Account number', '4471920'], ['Team', 'Sales'], ['Lawyer', 'Stone']];
  check([...['\t', ',', ': ', ' | '].map((s) => table(rows, s)), aligned(rows)].map((t) => [t, ['Heron', 'Boone', '1981', '4471920', 'Stone'], ['Name', 'Client', 'Date of birth', 'Account number', 'Team', 'Sales', 'Lawyer']]));
});

test('a title above the table, a missing last cell, a row that goes on below', () => check([
  ['Client list\t\t\nAs of May\t\t\nClient\tAccount number\tNote\nZorvane Kluxt\t44719203\tnew\nOphrys Dentine\t44719204', ['Zorvane', '44719203', 'Ophrys', '44719204'], ['Client', 'Account number', 'Note', 'new']],
  ['| Client | Name |\n|---|---|\n| Heron Quay LLC | Karen Baker |\n|  | Olive Marchetti |', ['Heron', 'Karen', 'Olive', 'Marchetti'], ['Client', 'Name']],
]));

test('several people in a cell, or a person and what they do', () => {
  for (const [cell, want] of [
    ['Camille Dubois; Jonathan Reyes', '[PERSON_1]; [PERSON_2]'], ['Zorvane Kluxt / Quenby Arkle', '[PERSON_1] / [PERSON_2]'], ['Kluxt, Zorvane; Arkle, Quenby', '[PERSON_1]; [PERSON_2]'],
    ['Camille Dubois, Senior Product Line Manager', '[PERSON_1], Senior Product Line Manager'], ['Issued by Camille Dubois', 'Issued by [PERSON_1]'], ['Dubois, Camille', '[PERSON_1]'],
    ['Zorvane Kluxt with Quenby Arkle walking through each setting', '[PERSON_1] with [PERSON_2] walking through each setting'], ['Dr. Baker and the team will review it', 'Dr. [PERSON_1] and the team will review it'],
    ['Dorsey, Hale and Baker LLP', '[ORG_1]'],
  ]) assert.equal(scrub(`| Task | Owner |\n|---|---|\n| Check | ${cell} |`).text.split('\n')[2], `| Check | ${want} |`);
  assert.equal(scrub('| Client | Status |\n|---|---|\n| Heron Quay LLC; Teche Marine LLC | Open |').text.split('\n')[2], '| [ORG_1]; [ORG_2] | Open |');
});

test('JSON and XML fields', () => check([
  ['{"owner": "Heron Quay", "client": "Blue Harvest", "team": "Sales"}', ['Heron', 'Harvest'], ['owner', 'client', 'Sales']],
  ['<client>Blue Harvest</client><reviewer>Stone</reviewer><status>open</status>', ['Harvest', 'Stone'], ['client', 'reviewer', 'open']],
  ['{"owner": "platform-team", "account": "Cash", "ssn": "on file"}', [], ['platform-team', 'Cash', 'on file']],
]));

test('what a person said after a role is no name', () => check([
  ['Doctor: Right. Let us begin.\nNurse: Good, and how are you?\nTeacher: Excellent', [], ['Right. Let us begin.', 'Good, and how are you?', 'Excellent']],
  ['Client, we met yesterday.\nOwner, please call back.', [], ['we met yesterday', 'please call back']],
  ['Lawyer: Stone\nJudge: Hon. Boone', ['Stone', 'Boone'], ['Lawyer', 'Judge']],
]));

test('long runs of blanks and one name many times take no time', () => {
  const start = performance.now();
  for (const t of [`Client:${' '.repeat(20_000)}x`, `Name${' '.repeat(20_000)}Team`, `${'\t'.repeat(20_000)}x`, `12 Quay${' '.repeat(20_000)}Street`]) scrub(t);
  scrub('Maria Thibodeaux signed. '.repeat(4_000), { strict: true });
  assert.ok(performance.now() - start < 15_000, `${Math.round(performance.now() - start)} ms`);
});
