// The third round of misses the dev split showed: shapes the patterns lacked, well-known companies, parties as contracts
// define them, and what a model is not sure of. Every person and private value here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { scrub } from '../src/node.js';

const gone = (cases) => { for (const [t, v] of cases) assert.ok(!scrub(t).text.includes(v), `${v} survived: ${scrub(t).text}`); };
const same = (texts) => { for (const t of texts) assert.equal(scrub(t).text, t); };

test('shapes: short birth years, coordinates in words, long IPv6, odd and cut-off email addresses, European streets', () => {
  gone([
    ['Date of Birth: 23rd May 97, note', '23rd May 97'],
    ["born May 3, '88 in", "'88"],
    ['| Date of Birth                               | 2006-06-02     |', '2006-06-02'],
    ['It is at Latitude: 35.8823, Longitude: -85.7076. Call', '85.7076'],
    ['(local_latlng: -24.5792815 175.831261) is', '175.831261'],
    ['from 2a02:4d60:1031:4c3f::85e1:7341:9203:4c56 today', '9203'],
    ['write to a$b$c$@verdetterra.example now', 'a$b$c$'],
    ['Email: rosa.moss@collins.\n', 'rosa.moss'],
    ['Payer: 08 Juliuspad\n', 'Juliuspad'],
    ['at 1/0 Schmiedtstr., Apt. 000', 'Schmiedtstr'],
    ['Hauptstraße 12 in town', 'Hauptstraße 12'],
    ['115 Running W\nFallon', '115 Running'],
    ['The security code for the credit card on file with the service provider is 365.', '365'],
    ['use 892761 to unlock the booth', '892761'],
    ['passwords such as v7K@b9mPz#3t5 are strong', 'v7K@b9mPz#3t5'],
    ['(nos. 14553-14554/89) both', '14553'],
  ]);
  same(['npm install react@latest and actions/checkout@v4', '5 Notepad files and 10 Launchpad apps', 'revenue in 2024 to open a store', 'time 12:30:45 and 10:20']);
});

test('well-known companies are found by name, in lower case too when the name is no ordinary word', () => {
  gone([['keep the Foot Locker note', 'Foot Locker'], ['those deere meetings', 'deere'], ['the BOEING order', 'BOEING'], ['a Kroger/Boeing deal', 'Kroger']]);
  same(['the best buy of the day', 'a visa for the trip', 'the target is met', 'send it with docusign']);
});

test('a party a contract or court paper defines is a name, and the thing it defines is not', () => {
  gone([
    ['a national, Şemsettin Gümüşdal (“the applicant”), on', 'Gümüşdal'],
    ['between Cocodrie Landing (the "Borrower") and', 'Cocodrie'],
    ['Teche Marine, a Louisiana corporation with offices at the port ("Lender").', 'Teche'],
    ['Northwynd (hereinafter referred to as the "Client")', 'Northwynd'],
    ['Henrietta Moss goes by Hank.', 'Hank'],
  ]);
  same(['the Government of France (“the Government”)', 'This Agreement (the "Agreement") and the Closing Date (the "Date").']);
});

test('what a model is not sure of stays in the text and is listed for a person to check', () => {
  const r = scrub('We saw the Simple Truth stand. The Agreement stands. northwynd is late.', { found: [
    { text: 'Simple Truth', type: 'ORG', maybe: true }, { text: 'The Agreement', type: 'ORG', maybe: true },
    { text: 'northwynd', type: 'ORG', maybe: true }, { text: 'not there', type: 'ORG', maybe: true }] });
  assert.equal(r.text, 'We saw the Simple Truth stand. The Agreement stands. northwynd is late.');
  assert.deepEqual(r.residual.map((x) => x.text), ['Simple Truth', 'northwynd']);
  // once the person lists it, or another find hides it, it is no longer left in
  assert.deepEqual(scrub('the Simple Truth stand', { terms: 'Simple Truth', found: [{ text: 'Simple Truth', type: 'ORG', maybe: true }] }).residual, []);
});

test('the new rules stay fast on long texts made to slow them', () => {
  for (const t of ['Foo Bar, a thing with '.repeat(5000), 'Alpha Beta Gamma '.repeat(6000), 'a!'.repeat(50000), 'lat 1 '.repeat(20000), 'password a1 '.repeat(10000), 'Foo ("'.repeat(20000), 'x@y '.repeat(20000), 'born ' + ' '.repeat(100000)]) {
    const c0 = process.cpuUsage(); scrub(t); const c = process.cpuUsage(c0);
    assert.ok((c.user + c.system) / 1000 < 10000, `${JSON.stringify(t.slice(0, 12))}… took ${((c.user + c.system) / 1000).toFixed(0)} ms of CPU`);
  }
});

test('a bare number a model takes for a person stays', () => {
  assert.equal(scrub('reply by 14 March', { found: [{ text: '14', type: 'PERSON' }] }).text, 'reply by 14 March');
});
