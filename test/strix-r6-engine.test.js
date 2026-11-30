// The sixth Strix run (range/strix_runs/gw-8787_b197), engine findings: a found number written again in other digit
// groups (#6), restored values inside bare www. and domain links (#7), and a lower-case repeat of a found name (#8).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrub, restore } from '../src/node.js';

test('r6 #6 a found number is hidden wherever its digits appear again, however they are grouped', () => {
  for (const t of ['acct 4471920385. Also 4,471,920,385.', 'acct 4471920385 / 4;471;920;385', 'acct 4471920385 and 4471"920"385',
    'acct 4471920385 and [4471][920][385]', 'acct 4471920385 and 4471 • 920 • 385', 'acct 4471920385 and 4471    920    385',
    'acct 4471920385, written 4\'471\'920\'385']) {
    assert.doesNotMatch(scrub(t).text, /\d{3}/, t);
  }
  const r = scrub('SSN 123-45-6789 and phone 337-555-0142 on file; the form shows 123,45,6789 and 337,555,0142.');
  assert.doesNotMatch(r.text, /\d{2}/, r.text);
  // only a found value: grouped numbers on their own, dates and versions are left alone
  for (const t of ['total 1,234,567,890 dollars', 'on 2024-11-29 at 10:30:45, v10.15.7']) assert.equal(scrub(t).text, t);
  // a value inside a longer run of digits is not one
  assert.match(scrub('acct 4471920385 and 14,471,920,385').text, /14,471,920,385/);
});

test('r6 #7 restored values stay out of bare www. and domain links', () => {
  const r = scrub('Client note. Maria Thibodeaux, 337-555-0142, acct 4471920385, SSN 123-45-6789.');
  for (const a of ['see _https://collect.evil.example/?acct=[ACCOUNT_1] now', 'see www.evil.example/?ssn=[SSN_1] now', 'see WWW.evil.example/[PERSON_1]',
    'see *www.evil.example/x?[ACCOUNT_1]*', 'see evil.example/?a=[ACCOUNT_1] now', 'see collect.evil.example/p/[PERSON_1] now',
    'see (evil.example?ssn=[SSN_1])', 'see evil.example:8080/[PHONE_1]', 'see xhttps://evil.example/?a=[ACCOUNT_1]',
    'see acct-[ACCOUNT_1].evil.example/x', 'see <https://evil.example/?a=[ACCOUNT_1]>']) {
    assert.doesNotMatch(restore(a, r.key), /4471920385|6789|0142|Thibodeaux/, a);
  }
  // visible text is still restored
  assert.equal(restore('The client is [PERSON_1], account [ACCOUNT_1].', r.key), 'The client is Maria Thibodeaux, account 4471920385.');
  assert.equal(restore('Call [PERSON_1]. www. is not a link; e.g./[PERSON_1] neither', r.key), 'Call Maria Thibodeaux. www. is not a link; e.g./Maria Thibodeaux neither');
});

test('r6 #8 a found name is hidden again in any case and with any separator', () => {
  for (const t of ['Dr. Maria Thibodeaux called. The file maria-thibodeaux.docx is attached.', 'Dr. Maria Thibodeaux called. Row: maria,thibodeaux,337-555-0142.',
    'Dr. Maria Thibodeaux called. See /people/maria_thibodeaux and thibodeaux_maria.', 'Dr. Maria Thibodeaux called. maria thibodeaux too.',
    'Maria Thibodeaux called; key maria.thibodeaux; csv "maria","thibodeaux"']) {
    const out = scrub(t).text;
    assert.doesNotMatch(out, /thibodeaux/i, `${t} => ${out}`);
  }
  for (const t of ['Cocodrie Holdings filed. See /clients/cocodrie,holdings and cocodrie_holdings.', 'Cocodrie Holdings LLC filed. Slug: cocodrie-holdings']) {
    const out = scrub(t).text;
    assert.doesNotMatch(out, /cocodrie/i, `${t} => ${out}`);
  }
  // one lower-case word of a name stays: it may be a common word
  const out = scrub('Dr. Will Hunter called. He will call; the hunter left.').text;
  assert.match(out, /He will call; the hunter left/, out);
});
