// Restore gives back the text that was scrubbed, to the letter. The key holds one value for each
// placeholder, so a find that takes in a word too many would come back in every other place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrub, restore } from '../src/node.js';

const exact = (texts) => { for (const t of texts) { const r = scrub(t); assert.equal(restore(r.text, r.key), t, r.text); } };
const reads = (cases) => { for (const [t, want] of cases) assert.equal(scrub(t).text, want); };

test('a number and the street on the next line are two values', () => {
  exact([
    'Call (985) 555-0142\nMain Street office is closed.\nThen call (985) 555-0142 again.',
    '(985) 555-0142\n12 Quay Street, Boston, MA 02110\nCall (985) 555-0142.',
    'Her SSN is 412-55-8890\nQuay Street 12, Boston\nSSN 412-55-8890 again.',
    'Account number 4471920385\nCanal Street branch\nAccount number 4471920385',
    'Boston, MA 02110\nMain Street branch\nBoston, MA 02110',
    '412-55-8890 Baker Street signed. 412-55-8890.',
    'Tel 985 555 0142 12 Quay Street, Boston. Tel 985 555 0142.',
    'Card 4111 1111 1111 1111 12 Quay Street. Card 4111 1111 1111 1111.',
    'DOB 03/14/1985 12 Quay Street, Boston. DOB 03/14/1985',
    'Zip 02110 Main Street. Zip 02110-1234 Main Street.',
  ]);
  reads([['(985) 555-0142\n12 Quay Street, Boston, MA 02110\nCall (985) 555-0142.', '[PHONE_1]\n[ADDRESS_1]\nCall [PHONE_1].']]);
});

test('a labelled number ends at its line when the next line starts with a number', () => {
  reads([
    ['Account number 4471920385\n10 A.M. on Monday', 'Account number [ACCOUNT_1]\n10 A.M. on Monday'],
    ['1. Call 985 555 0142\n2. Send the form', '1. Call [PHONE_1]\n2. Send the form'],
    ['Account number: 4471920385\nSSN: 412-55-8890', 'Account number: [ACCOUNT_1]\nSSN: [SSN_1]'],
  ]);
});

test('two addresses in neighbouring sentences or lines stay two', () => {
  exact([
    'We met at 14 Quay Street. 20 Oak Avenue is hers. Send it to 14 Quay Street, please.',
    'We met at 14 Quay St. 20 Oak Ave. is hers. Send it to 14 Quay St, please.',
    'We met at 14 Quay Street\n20 Oak Avenue is hers. Send it to 14 Quay Street, please.',
    'He lives at 14 St. James Street. She at 12 Mt. Vernon Drive.',
    'He lives at 1200 Highway 90 East, Houma. She at 100 Park Avenue.',
    'Section 5. Road works at 14 Quay Street. Road works end at 14 Quay Street, soon.',
  ]);
  reads([['We met at 14 Quay Street. 20 Oak Avenue is hers.', 'We met at [ADDRESS_1]. [ADDRESS_2] is hers.']]);
});

test('a number inside a link or an address has its own placeholder', () => {
  exact([
    'See https://portal.example/claims/4471920385 for account number 4471920385. Account number 4471920385.',
    'See https://portal.example/p/985-555-0142 or call 985-555-0142.',
    'Mail maria.985-555-0142@quay.example or call 985-555-0142.',
  ]);
});

test('the full stop of a sentence, quotes and brackets stay where they were', () => {
  const values = ['Teche Marine Inc', 'Egret Energy LLC', 'Maria Thibodeaux', 'Dr. Maria Thibodeaux', '14 Quay St', '14 Quay Street, Boston, MA 02110',
    '14 Quay Street, Apt. 5', '(985) 555-0142', '412-55-8890', 'maria@quay.example', 'https://quay.example/a', 'password: Tr9xKa!a'];
  const around = [['We met ', '. Then lunch.'], ['We met ', '.'], ['We met ', ', then left.'], ['"', '."\nNext line.'], ['(', '.) Next.'], ['Is it ', '?']];
  exact(values.flatMap((v) => [...around.map(([a, b]) => a + v + b), `We met ${v}.\n\nThen ${v} left.`]));
  exact(['"Egret Energy LLC" is late.', '“Egret Energy LLC” is late.', 'He said "Maria Thibodeaux" twice.', '"He lives at 12 Main Street," they said', 'address="12 Main Street" city="Boston"']);
  reads([['Teche Marine Inc. shall pay. Teche Marine Inc. agrees.', '[ORG_1]. shall pay. [ORG_1]. agrees.']]);
});

test('a range of house numbers is hidden whole', () => {
  for (const t of ['Office at 12-14 Quay Street, Boston, MA 02110.', 'Office at 12–14 Quay Street, Boston, MA 02110.', 'Office at 1200-1210 Oak Avenue, Houma, LA 70360.']) assert.equal(scrub(t).text, 'Office at [ADDRESS_1].');
});

test('times, dates, counts and rules before a word like Dr. or Court are no addresses', () => {
  for (const t of [
    'The call is at 10 A.M. Dr. aside, all agree.', 'We start at 5:00 PM PT sharp.', 'On 1 November 2001 the Court heard the case.', 'Rates rose by one 50 basis point step.',
    'It costs 5 ct a page.', 'There are 12 people on the way.', 'It is 15 minutes by road.', 'See Rule 52 § 1 of the Rules of Court.', 'We saw 20 patients. Dr. visits rose.',
  ]) assert.doesNotMatch(scrub(t).text, /ADDRESS/, t);
  reads([['The call is at 10 A.M. Dr. Maria Thibodeaux will join.', 'The call is at 10 A.M. Dr. [PERSON_1] will join.']]);
});

test('an ordinary word with a hyphen is no user name', () => {
  const t = 'We want real-time, high-quality and cross-functional work from self-employed people.';
  assert.equal(scrub(t).text, t);
});

test('the \'s after a name stays', () => {
  reads([
    ['Dr. Maria Thibodeaux called. Maria Thibodeaux\'s file is here, and so is Maria’s.', 'Dr. [PERSON_1] called. [PERSON_1]\'s file is here, and so is [PERSON_1]’s.'],
    ['Egret Energy Partners LLC called. We model Egret\'s revenue.', '[ORG_1] called. We model [ORG_1]\'s revenue.'],
  ]);
  exact(['Dr. Maria Thibodeaux called. Maria Thibodeaux\'s file is here.', 'Teche Marine LLC\'s lawyer wrote to Ophrys Dentine\'s bank.']);
});

test('laws, court reports and amounts under a label stay', () => {
  for (const t of ['The court cited 347 U.S. 483 and 410 S.W.2d 12.', 'It is barred by 15 U.S.C. § 78 and 29 C.F.R. § 1910.12.', 'Claim: 1200.50\nPolicy: 99.10']) assert.equal(scrub(t).text, t);
});

test('a bank message: the name and street under an account number', () => {
  const r = scrub(':50K:/12345678\nMaria Thibodeaux\n12 Quay Street\nBoston\n:59:/87654321\nRemy Guidry\n9 Mill Lane\nSalem');
  assert.doesNotMatch(r.text, /Quay|Mill Lane|Thibodeaux|Guidry/);
});

test('deleted text that Word still holds is read with its label and in its column', () => {
  reads([
    ['Client: Maria Thibodeaux\n[deleted: Client: Remy Guidry]\nSSN: 412-55-8890\n[deleted: SSN: 412-55-8891]', 'Client: [PERSON_1]\n[deleted: Client: [PERSON_2]]\nSSN: [SSN_1]\n[deleted: SSN: [SSN_2]]'],
    ['| Client | Status |\n| Boone | Open |\n| [deleted: Stone] | [deleted: Closed] |', '| Client | Status |\n| [ORG_1] | Open |\n| [deleted: [ORG_2]] | [deleted: Closed] |'],
  ]);
});

test('hostile texts for the address, phone and joining rules take no time', () => {
  const start = performance.now();
  for (const [bit, n] of [['985 555 0142 12 Quay Street\n', 1500], ['12 Elm Dr. Dr. ', 3000], ['12 a the the the ', 3000], ['12-', 15_000], ['12 1/2 ', 7000], ['Street ', 7000], ['1', 50_000], ['On 1 November 2001 the Court decided. ', 1500], ['a] ', 15_000]]) scrub(bit.repeat(n));
  assert.ok(performance.now() - start < 15_000, `${Math.round(performance.now() - start)} ms`);
});
