import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrub } from '../src/node.js';

const out = (t) => scrub(t).text;

test('the rest of an address goes with its street', () => {
  for (const a of ['740 Olson Summit, Apt. 461', '24 High Street,\n   London,\n   EC4M 7JB', '85166 Davis Mount, 90304, West Sarah', '30376 Burke Curve, North Robertmouth, 92768',
    '1234 Main Street\nLondon, UK NW1 2JA', '1 Main Street/Springfield/IL62701/US', '123 Main Street, Toronto, Ontario, M5J 1K9, Canada', '1234 Industrial Drive, Toronto, ON, M5A 1T1',
    '2455 Bayou Road NW, Suite C-20', '12 Oak Street, Lafayette, LA'])
    assert.equal(out(`Send it to ${a}`), 'Send it to [ADDRESS_1]', a);
});

test('but not what only stands after it', () => {
  assert.equal(out('We met at 12 Oak Street, Monday at noon.'), 'We met at [ADDRESS_1], Monday at noon.');
  assert.equal(out('45 High Street, Accounting, Legal and HR moved.'), '[ADDRESS_1], Accounting, Legal and HR moved.');
  assert.equal(out('12 Main Street\nTotal Due\n5,000'), '[ADDRESS_1]\nTotal Due\n5,000');
  assert.equal(out('200 Pine Street, Suite 2400\nDear Ms. Alvarez,'), '[ADDRESS_1]\nDear Ms. [PERSON_1],');
  assert.equal(out('Send it to 9 Bay Road\nMaria Thibodeaux will sign.'), 'Send it to [ADDRESS_1]\n[PERSON_1] will sign.');
});

test('the rest of a link and of a company name', () => {
  assert.equal(out('See https://egret.example.com/a?t=Implementation%20Guide&client=Teche now'), 'See [URL_1] now');
  assert.equal(scrub('Cocodrie Insights called.', { terms: 'Cocodrie = ORG' }).text, '[ORG_1] called.');
  assert.equal(scrub('It banks at Bank of Teche, N.A. for now.', { terms: 'Bank of Teche = ORG' }).text, 'It banks at [ORG_1] for now.');
  assert.equal(scrub('We audit Cocodrie and Subsidiaries.', { terms: 'Cocodrie = ORG' }).text, 'We audit [ORG_1].');
});

test('widening stays linear on a long run of address-like text', () => {
  const t = performance.now();
  out('12 Oak Street, Lafayette, '.repeat(4000));
  assert.ok(performance.now() - t < 4000);
});
