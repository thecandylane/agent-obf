// What the answer-quality test (eval/answers) found hidden by mistake, each as a small text. Made-up names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrub, restore } from '../src/node.js';

const ORG = (...texts) => texts.map((text) => ({ text, type: 'ORG', score: 0.9 }));

test('a code with a year in it does not take the year out of every date', () => {
  const r = scrub('Reference: CLM-2026-0788\nIssued 30 March 2026, updated 2026-04-02.', { found: [{ text: 'CLM-2026-0788', type: 'HANDLE', score: 0.9 }] });
  assert.ok(!r.text.includes('CLM-2026-0788'));
  assert.match(r.text, /Issued 30 March 2026, updated 2026-04-02\./);
});

test('a plain word of a longer name stays where it stands alone, if the text uses it as a plain word', () => {
  const text = 'Egret Hybrid Work Policy covers hybrid days and every policy. Subject line: Hybrid pattern. Policy owner: Egret.';
  const r = scrub(text, { found: ORG('Egret Hybrid Work Policy') });
  assert.match(r.text, /Subject line: Hybrid pattern\. Policy owner: \[\w+_1\]\./);
  // in the next message of the session too, and nothing the session gives back says otherwise
  assert.match(scrub('Who owns the Hybrid pattern at Egret?', { session: JSON.parse(JSON.stringify({ entities: r.entities })) }).text, /the Hybrid pattern at \[\w+_1\]\?/);
  assert.match(scrub('Who owns the Hybrid pattern at Egret?', { session: r.session }).text, /the Hybrid pattern at \[\w+_1\]\?/);
  assert.equal(restore(r.spans[0].id, r.key), 'Egret Hybrid Work Policy');
});

test('...but a name with one real word keeps it, and a person keeps every part', () => {
  assert.ok(!/Summit/.test(scrub('Summit Partners LLC called. We reached the summit. Summit agreed.').text));
  assert.ok(!/Grace|Okonkwo/.test(scrub('Grace Okonkwo asked for a grace period. Grace agreed.').text));
  assert.ok(!/\bCam\b/.test(scrub('Camille Dubois | Cam | cam.dubois@egret.example\nCam signed.').text));
});

test('a job, a role, a size and the line after an IP address are not names or addresses', () => {
  assert.match(scrub('Robert Hutchins | Chief Financial Officer').text, /\| Chief Financial Officer$/);
  assert.match(scrub('Customer shall pay Egret LLC.', { found: ORG('Customer') }).text, /^Customer shall pay \[ORG_1\]/);
  assert.match(scrub('the 2x contract-value reference point in clause 6.1').text, /2x contract-value reference point/);
  assert.match(scrub('IP address: 192.168.1.100\nAffected user\'s street address: 310 Marshall Lane').text, /\nAffected user's street address: \[ADDRESS_1\]$/);
  assert.equal(scrub('Our San Antonio office').text, 'Our San Antonio office');
});

test('a table keeps its cells: the | after a number is not a 1', () => {
  const r = scrub('| a@egret.example, +1-404-555-0231 | 1 business day |\n| +1-404-555-0281 | 2 business days |');
  assert.equal(r.text, '| [EMAIL_1], [PHONE_1] | 1 business day |\n| [PHONE_2] | 2 business days |');
  assert.ok(!/4155550|23/.test(scrub('call 4l5-555-0|23 now').text), 'inside a number it still reads as a 1');
});

test('a value with a comma that a model found goes whole', () => {
  const r = scrub('residing at 905 Smith Key, New Olivia, and QuickCash Ltd., a company', { found: [{ text: '905 Smith Key, New Olivia', type: 'ADDRESS', score: 0.9 }] });
  assert.match(r.text, /^residing at \[ADDRESS_1\], and \[ORG_1\]\.?, a company$/);
});

test('one address or site written two ways is one placeholder', () => {
  const r = scrub('The office is at 555 Eglinton Avenue West, Toronto, Ontario. Visit https://cocodrie-travel.com for tips.');
  const q = scrub('Who works at 555 Eglinton Avenue West? What does cocodrie-travel.com provide?', { session: r.session });
  assert.equal(q.text, 'Who works at [ADDRESS_1]? What does [URL_1] provide?');
});

test('labels, verbs, amounts and the end of a sentence are not names', () => {
  assert.match(scrub('reach us at email max@egret.example', { found: [{ text: 'email', type: 'EMAIL', score: 0.9 }] }).text, /at email \[EMAIL_1\]/);
  for (const t of ['Third parties handle customer data. Customer Rights.', 'a loan of Ten Million Dollars', 'Ask the Office of the CFO. Steps 1 to 4 follow.']) assert.equal(scrub(t).text, t);
});
