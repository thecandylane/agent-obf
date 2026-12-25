// Misses the dev split showed, by class: names written in lower case, and what the rules had no clue for.
// Every value here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { scrub } from '../src/node.js';
import { fieldOf } from '../src/patterns.js';

// CPU time, not wall time: a busy machine slows the clock, not the work. The limit leaves room for a slow CI machine (these
// take 1 s here, 3 s there); a rule that grows with the square of the text takes far longer
const fast = (t, ms = 10000) => {
  const c0 = process.cpuUsage();
  scrub(t);
  const c = process.cpuUsage(c0), took = (c.user + c.system) / 1000;
  assert.ok(took < ms, `${JSON.stringify(t.slice(0, 12))}… took ${took.toFixed(0)} ms of CPU`);
};

test('chat in lower case: a known first name that is not also a word, with a known surname after it', () => {
  for (const [t, gone] of [
    ['greg said the deck is late', 'greg'],
    ['loop in sarah and marcus before friday', 'sarah'],
    ['loop in sarah and marcus before friday', 'marcus'],
    ["theo's numbers look off", 'theo'],
    ['also kate russo from the bank reached out', 'russo'],
    ['need to vent about sarah. she is being weird', 'sarah'],
    ['send it to john, he does the walkthrough', 'john'],
  ]) assert.ok(!scrub(t).text.includes(gone), `${gone} survived: ${t}`);
  // names that are also words stay words; so do Latin and NaN
  for (const t of ['will you mark the rose bed', 'the court found, inter alia, a breach', 'value was nan after the cast', 'the judge noted the delay'])
    assert.equal(scrub(t).text, t);
});

test('lower case names that are also words, by what is around them', () => {
  for (const [t, gone] of [
    ['did you see the email from mike donnelly about it', 'donnelly'],
    ['did you see the email from mike donnelly about it? ask mike', 'mike'],
    ['mike said around 2pm', 'mike'],
    ['my name is maria thibodeaux and i work here', 'thibodeaux'],
    ['hi maria, can you send it', 'maria'],
    ['cc: remy', 'remy'],
    ["mike's team keeps moving the goalposts", 'mike'],
    ['did you see that email from mike about the deal?', 'mike'],
    ['gonna touch base with you first, then escalate to mike', 'mike'],
    ['hey ben lol just got out of a meeting', 'ben'],
    ['mike can you cc me on the docs', 'mike'],
    ["it's just their renewal. mike sorensen's swamped", 'sorensen'],
  ]) assert.ok(!scrub(t).text.includes(gone), `${gone} survived: ${t}`);
  assert.match(scrub('my name is maria thibodeaux and i work here').text, /\] and i work here$/);
  for (const t of ['hey team, quick q', 'hi there, any news?', 'check the mike before the call', 'he tried to rob the store',
    "the trial judge's ruling stands"]) assert.equal(scrub(t).text, t);
});

test('given names from outside the US lists, and words the dictionary writes capitalized stay', () => {
  for (const [t, gone] of [['Registration desk: Priya Raman from 07:45.', 'Priya'], ['Talk to Günter Ebert today.', 'Günter']])
    assert.ok(!scrub(t).text.includes(gone), `${gone} survived: ${t}`);
  for (const t of ['We ship to Canada on Tue and Jul 3.', 'Per the contract, rates increase.', 'See the EDI Implementation Guide for ROI.'])
    assert.equal(scrub(t).text, t);
});

test('a nickname is the same person: one placeholder, and found again on its own', () => {
  for (const t of ['Prepared by: Camille "Cam" Dubois. Later Camille Dubois and Cam met.', 'Rajesh Patel (Raj), Credit Risk. Raj agreed.',
    'Jennifer Park (goes by Jen) said so. Ask Jen.']) {
    const r = scrub(t);
    assert.equal(new Set(r.spans.map((s) => s.id)).size, 1, `${t} → ${r.text}`);
    assert.doesNotMatch(r.text, /Cam\b|Raj\b|Jen\b/, r.text);
  }
  for (const t of ['Kendall Square (Cambridge) is near.', 'Sam Okafor (Sportswear) agreed.']) assert.match(scrub(t).text, /\((?:Cambridge|Sportswear)\)/);
});

test('a message that opens or closes with names alone', () => {
  for (const [t, gone] of [['Ray,\n\nI reviewed the memo.', 'Ray'], ['Ray and Greg,\n\nThank you both.', 'Greg'],
    ['Hi Hannah, Priya, and Kate —\n\nI locked it.', 'Priya'], ['Thanks for moving quickly.\n\nRay', 'Ray'], ['Two items.\n\n—Ben', 'Ben']])
    assert.ok(!scrub(t).text.includes(gone), `${gone} survived: ${t}`);
  for (const t of ['Report follows.\n\nConfidential', 'Note,\nthis is it.', 'hi team,\n\nnotes below']) assert.equal(scrub(t).text, t);
});

test('a table without outer pipes: its ids and account numbers are taken; "Employee ID" is an id column', () => {
  const t = 'Advisor | Employee ID | Account number | Role\nMaria Thibodeaux | TCH-208814 | 8842-4471 | Lead analyst\nRemy Guidry | TCH-141207 | 8842-4472 | Associate';
  const out = scrub(t).text;
  for (const v of ['208814', '141207', '8842-4471', '8842-4472']) assert.ok(!out.includes(v), `${v} survived:\n${out}`);
  assert.match(out, /Lead analyst/);
  assert.equal(fieldOf('Employee ID').type, 'ID');
  assert.equal(fieldOf('Employee').type, 'PERSON');
});

test('any capitalized word, a middle initial, then a known surname', () => {
  assert.ok(!scrub('Insurance Risk Analysis for Hansjürgen O. Ebert\n\nIntroduction').text.includes('Hansjürgen'));
  assert.equal(scrub('See Appendix B. Summary follows.').text, 'See Appendix B. Summary follows.');
  assert.match(scrub('Plan B. Smith agreed.').text, /^Plan B\. \[PERSON_1\] agreed\.$/);
});

test('street addresses with the other USPS suffixes, capitalized', () => {
  for (const [t, gone] of [['The street_address (740 Olson Summit, Apt. 461) was confirmed.', 'Olson Summit'], ['residing at 30376 Burke Curve, North', 'Burke Curve']])
    assert.ok(!scrub(t).text.includes(gone), `${gone} survived: ${scrub(t).text}`);
  for (const t of ['Call +1-301-555-0168\nJordan Mills joined.', 'We saw 3 Points of view.']) assert.doesNotMatch(scrub(t).text, /ADDRESS/);
});

test('the words company names most often end in: Motors, Brewery, Airlines', () => {
  for (const [t, gone] of [['A recall from Cocodrie Motors, issued today.', 'Cocodrie'], ['Teche Brewery shipped it.', 'Teche']])
    assert.ok(!scrub(t).text.includes(gone), `${gone} survived: ${scrub(t).text}`);
  assert.match(scrub('Jordan Mills called.').text, /\[PERSON_1\]/);
  for (const t of ['The Data Center opens.', 'Read the Market Research today.']) assert.equal(scrub(t).text, t);
});

test('a name part inside a longer value keeps that value its own: a Slack id is not the person named elsewhere', () => {
  const r = scrub('followed up with Dave Reinhardt today. also <@U02DAVE_OKAFOR> asked about it');
  const ids = r.spans.map((s) => s.id);
  assert.equal(new Set(ids).size, 2, JSON.stringify(r.spans));
});

test('the lower case name rule stays linear', () => {
  fast('greg '.repeat(40000));
  fast('kate russo '.repeat(20000));
  fast('Camille "Cam" Dubois (Cam) '.repeat(8000));
  fast('Camille Dubois Camille Dubois (Cam'.repeat(6000));
  fast('a | b | 1\n'.repeat(20000));
  fast('1 Aa Bb Cc '.repeat(20000));
  // blank lines were quadratic in the greeting rule before this branch
  fast('\n\n'.repeat(100000));
  fast('\n \n Ray Ray'.repeat(20000));
  for (const t of ['name is '.repeat(25000), 'Hi Aa, Bb, '.repeat(18000), "x. mike's ".repeat(20000), 'Aa A. '.repeat(30000)]) fast(t);
  fast('a | Employee ID |' + ' x |'.repeat(50000));
});
