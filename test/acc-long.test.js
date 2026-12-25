// Long documents (PrivacyBench's PDF and DOCX pages): what a document writes for a name it gave in full earlier, and
// one placeholder per person. Every value here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { scrub } from '../src/node.js';

const ids = (r, word) => [...new Set(r.spans.filter((s) => s.text === word).map((s) => s.id))];
// CPU time, not wall time: a busy or throttled machine slows the clock, not the work
const fast = (t, opts = {}, ms = 10000) => {
  const c0 = process.cpuUsage();
  scrub(t, opts);
  const c = process.cpuUsage(c0), took = (c.user + c.system) / 1000;
  assert.ok(took < ms, `${JSON.stringify(t.slice(0, 16))}… took ${took.toFixed(0)} ms of CPU`);
};

test('initials of a person named in full: M.T., M. T.; not MT, not 10 A.M.', () => {
  const r = scrub('Printed for Maria Thibodeaux: M.T. ____ / date. Initialled M. T. again. MT stays, so does mt.');
  assert.doesNotMatch(r.text, /M\.\s?T/);
  assert.match(r.text, /MT stays, so does mt\.$/);
  assert.equal(new Set(r.spans.map((s) => s.id)).size, 1);
  assert.match(scrub('Anna Martin signed at 10 A.M. on Friday.').text, /10 A\.M\./);
});

test('acronym of an organization named in full: TCH, C&H; in capitals only', () => {
  const found = [{ text: 'Teche Clinical Hospital', type: 'ORG' }, { text: 'Cocodrie & Holdings', type: 'ORG' }];
  const r = scrub('Teche Clinical Hospital signed; the TCH contract stands. Cocodrie & Holdings agreed and C&H paid. tch and CH stay.', { found });
  assert.doesNotMatch(r.text, /TCH|C&H/);
  assert.match(r.text, /tch and CH stay\.$/);
  assert.deepEqual(ids(r, 'TCH'), ids(r, 'Teche Clinical Hospital'));
});

test('an acronym two organizations share belongs to neither', () => {
  const found = [{ text: 'Teche Clinical Hospital', type: 'ORG' }, { text: 'Thibodeaux Coastal Holdings', type: 'ORG' }];
  const r = scrub('Teche Clinical Hospital and Thibodeaux Coastal Holdings met. TCH wrote.', { found });
  assert.doesNotMatch(r.text, /TCH/);
  const [tch] = ids(r, 'TCH');
  assert.ok(![...ids(r, 'Teche Clinical Hospital'), ...ids(r, 'Thibodeaux Coastal Holdings')].includes(tch));
});

test('a nickname takes the placeholder of the one person it may stand for', () => {
  let r = scrub('Michael Thibodeaux called. Mike Thibodeaux said yes; Mike agreed and Thibodeaux left.');
  assert.equal(new Set(r.spans.map((s) => s.id)).size, 1);
  r = scrub('Theresa Broussard signed. Terry agreed.');
  assert.deepEqual(ids(r, 'Terry'), ids(r, 'Theresa Broussard'));
  // two people it may stand for: its own placeholder, still hidden
  r = scrub('Samantha Broussard and Samuel Thibodeaux came. Sam left.');
  assert.equal(new Set(r.spans.map((s) => s.id)).size, 3);
  assert.doesNotMatch(r.text, /Sam\b/);
  // two people with nicknames: never one placeholder for both
  r = scrub('Jennifer Broussard | Jen | a\nJennifer Thibodeaux | Jen | b\nJen left.');
  assert.notDeepEqual(ids(r, 'Jennifer Broussard'), ids(r, 'Jennifer Thibodeaux'));
});

test('a short name in the cell or bracket after a full name is that person everywhere', () => {
  const r = scrub('Rajesh Thibodeaux | Raj | Partner Manager\nAllow two minutes for Raj to re-level. Dominic Broussard (Dom) too; Dom left.');
  assert.doesNotMatch(r.text, /Raj|Dom/);
  assert.deepEqual(ids(r, 'Raj'), ids(r, 'Rajesh Thibodeaux'));
  // a cell that is not a short form of the first name stays
  assert.match(scrub('Maria Thibodeaux | Director | x. The Director agreed.').text, /\| Director \|.*The Director agreed/);
});

test('initials before a name are part of it, and say which person: A. D. Thibodeaux, not B. Thibodeaux', () => {
  let r = scrub('Aaron David Thibodeaux signed; A. D. Thibodeaux agreed.');
  assert.doesNotMatch(r.text, /A\. D\./);
  assert.equal(new Set(r.spans.map((s) => s.id)).size, 1);
  r = scrub('The applicant, Mr. Gunnar Thibodeaux, and his brother Mr. B. Thibodeaux. Mr. Gunnar Thibodeaux again.');
  assert.notDeepEqual(ids(r, 'B. Thibodeaux'), ids(r, 'Gunnar Thibodeaux'));
});

test('an "s" written apart is a possessive only after an apostrophe: "Thibodeaux / S. Broussard" is two people', () => {
  const r = scrub('Maria Thibodeaux met. M. Thibodeaux / S. Broussard signed; the Thibodeauxs and Thibodeaux\'s team.');
  assert.ok(!r.spans.some((s) => s.text.includes('/')), JSON.stringify(r.spans.map((s) => s.text)));
  assert.doesNotMatch(r.text, /Thibodeaux/);
});

test('a nickname in quotes inside a surname with an inner capital: Vincent "Vince" DiMartino', () => {
  const r = scrub('Vincent "Vince" DiMartino, supervision officer. DiMartino agreed. Vince left.');
  assert.doesNotMatch(r.text, /Vince|DiMartino/);
  assert.equal(new Set(r.spans.map((s) => s.id)).size, 1);
});

test('the long-document rules stay linear on 200 KB of adversarial text', () => {
  const people = Array.from({ length: 4000 }, (_, i) => `John ${String.fromCharCode(65 + (i % 26))}${'abcdefghij'[i % 10]}${'klmnopqrst'[(i / 10 | 0) % 10]}son`).join(', ');
  for (const t of [
    'Di Martino "DiMa" DiMartino '.repeat(7000),
    'Aaaa "Bb" '.repeat(20000),
    'A. '.repeat(70000),
    'Maria Thibodeaux | '.repeat(10000),
    'Maria Thibodeaux (M'.repeat(10000),
    'M.T. '.repeat(40000) + 'Maria Thibodeaux',
    `${people}. Jo and Mike and John left. `.repeat(4),
    'Teche Clinical Hospital TCH '.repeat(7000),
  ]) fast(t, { found: [{ text: 'Teche Clinical Hospital', type: 'ORG' }] });
});

test('an invoice: a role in brackets, a model-found invoice number, a model-found acronym', () => {
  const t = 'INVOICE INV-2026-0418, due 12/31/2026. Attn: Marguerite Thibodeaux (CFO). Ask the CFO or Maria Lopez (ML). Pay by ACH.';
  const r = scrub(t, { found: [{ text: 'INV-2026-0418', type: 'ACCOUNT' }, { text: 'ACH', type: 'PERSON' }, { text: 'Maria Lopez', type: 'PERSON' }] });
  assert.match(r.text, /due 12\/31\/2026\./); // the year inside the invoice number is not every 2026
  assert.match(r.text, /\(CFO\)\. Ask the CFO/); // a role, not Marguerite's acronym
  assert.match(r.text, /Pay by ACH\.$/); // a payment method, not a person
  assert.doesNotMatch(r.text, /INV-2026|Thibodeaux|Lopez|\(ML\)/); // a person's own initials still are
  assert.doesNotMatch(scrub('Ask RJ about the feeds.', { found: [{ text: 'RJ', type: 'PERSON' }] }).text, /RJ/); // other short capitals stay found
});
