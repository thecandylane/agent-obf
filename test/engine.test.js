// What must never get through, and what must never be taken. Every value here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { scrub, restore, fold, keepWord } from '../src/node.js';

const MEMO = `MEMO — Teche Consulting Group (TCG)
Prepared by: Dr. Maria Thibodeaux
To: John Smith, CFO, Egret Energy Partners LLC
Re: Teche's engagement for Egret

John — per our call (225) 555-0142, please wire to routing 065000090, acct 1234567890.
Maria's email: maria.thibodeaux@techeconsulting.example. SSN on file: 123-45-6789. Card 4111 1111 1111 1111.
Office: 5800 Corporate Blvd, Suite 300, Baton Rouge, LA 70808. Smith asked whether TCG can model Egret's Q3 revenue ($4.2M).
Sincerely,
Maria Thibodeaux`;

/** Whether a value survives in a text, through the same folding the engine uses (look-alikes, case, separators). */
const survives = (out, value) => fold(out.replace(/\[[A-Z_]+_\d+\]/g, ' ')).folded.toLowerCase().replace(/[^a-z0-9]+/g, ' ')
  .includes(fold(value).folded.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim());

test('a consulting memo: no name, number or address survives, and each entity keeps one placeholder', () => {
  const r = scrub(MEMO, { terms: 'Egret = ORG' });
  for (const v of ['Teche', 'TCG', 'Maria', 'Thibodeaux', 'John', 'Smith', 'Egret', '555-0142', '065000090', '1234567890',
    'maria.thibodeaux', 'techeconsulting', '123-45-6789', '4111 1111 1111 1111', '5800 Corporate Blvd', '70808']) {
    assert.equal(survives(r.text, v), false, `${v} survived:\n${r.text}`);
  }
  const persons = r.entities.filter((e) => e.type === 'PERSON');
  assert.equal(persons.length, 2, `Maria and John, each once: ${JSON.stringify(persons)}`);
  assert.match(r.text, /\$4\.2M/, 'the figure stays');
  assert.match(r.text, /Q3 revenue/, 'the subject stays');
});

test('restore puts every value back exactly, however the model wrote the placeholder', () => {
  const r = scrub(MEMO, { terms: 'Egret = ORG' });
  const back = restore(r.text, r.key);
  assert.equal(/\[[A-Z_]+_\d+\]/.test(back), false, 'no placeholder is left');
  for (const e of r.entities) assert.ok(e.values.includes(r.key.map[e.id]) || e.values.some((v) => r.key.map[e.id].includes(v.replace(/['’]s$/, ''))), e.id);
  assert.equal(r.key.map[r.entities.find((e) => e.values.includes('Maria Thibodeaux')).id], 'Maria Thibodeaux', 'the fullest form, not "Maria\'s"');
  const [p] = r.entities.filter((e) => e.type === 'PERSON');
  for (const form of [`[${p.id}]`, p.id, p.id.replace('_', ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase()), `[${p.id.toLowerCase()}]`, p.id.replace('_', '-'),
    // as Google Docs writes it when a document leaves as Markdown
    `\\[${p.id.replace('_', '\\_')}\\]`, `[${p.id.replace('_', '\\_')}]`, `\\[${p.id}\\]`, p.id.replace('_', '\\_')]) {
    assert.equal(restore(`Ask ${form} today.`, r.key), `Ask ${r.key.map[p.id]} today.`, form);
  }
  assert.equal(restore(`C:\\Users\\[${p.id}]\\Docs`, r.key), `C:\\Users\\${r.key.map[p.id]}\\Docs`, 'a path keeps its backslashes');
  assert.equal(restore('See Table 1 and PERSON_99.', r.key), 'See Table 1 and PERSON_99.', 'ids not in the key stay');
});

test('look-alike letters, other scripts\' digits, odd dashes and invisible characters hide nothing', () => {
  const cases = [
    ['SSN １２３－４５－６７８９ on file', '６７８９'], // fullwidth digits and dash
    ['call 225–555–0142 today', '0142'], // en dashes
    ['card 4111​1111 1111 1111', '1111 1111'], // a zero-width space inside
    ['email mаria@acme-corp.com', 'acme'], // Cyrillic a
    ['SSN ١٢٣-٤٥-٦٧٨٩', '٦٧٨٩'], // Arabic-Indic digits
    ['To: Jоhn Smith', 'Smith'], // Cyrillic o in the name
  ];
  for (const [text, bit] of cases) {
    const r = scrub(text);
    assert.equal(r.text.includes(bit), false, `${JSON.stringify(text)} → ${JSON.stringify(r.text)}`);
  }
});

test('the user\'s words are found in every spelling: case, possessive, plural, joined, hyphenated, glued', () => {
  const text = `TECHE reviewed it. Teche's view: the Teches agree. See teche-consulting.example, TecheClient and mytechereport.pdf.`;
  const r = scrub(text, { terms: 'Teche = ORG' });
  assert.equal(/teche/i.test(r.text), false, r.text);
});

test('an email\'s name and domain are found again elsewhere in the text', () => {
  const r = scrub('Write to maria.thibodeaux@egretenergy.example. Thibodeaux will reply. EgretEnergy pays.');
  assert.equal(/thibodeaux|egretenergy/i.test(r.text), false, r.text);
});

test('an economist\'s figures, years, quarters and percentages stay', () => {
  const text = 'GDP grew 3.1% in Q3 2024 (FY2024: $21,354,105 million). Employment rose to 1,234,567 jobs; CPI was 312.23. The 10-year yield hit 4.25% on 2024-10-01.';
  const r = scrub(text);
  assert.equal(r.text, text, r.text);
});

test('dates and ages stay unless their category is on; dates of birth never stay', () => {
  const t = 'Signed 2024-03-01. Date of birth: 1971-04-12. Age 53.';
  assert.equal(scrub(t).text, 'Signed 2024-03-01. Date of birth: [DOB_1]. Age 53.');
  assert.match(scrub(t, { categories: { dates: true, quasi: true } }).text, /Signed \[DATE_1\]\. .*Age \[AGE_1\]/);
});

test('credentials: cloud keys, tokens, passwords in a line, a sentence or Markdown', () => {
  const t = `AWS key AKIAIOSFODNN7EXAMPLE
token: ghp_${'a1B2'.repeat(9)}
**Password**: H9$kMp2LzXq!
The password used for this test was F9$gKp2LmWx!5.`;
  const r = scrub(t);
  for (const v of ['AKIAIOSFODNN7EXAMPLE', 'ghp_', 'H9$kMp2LzXq!', 'F9$gKp2LmWx!5']) assert.equal(r.text.includes(v), false, r.text);
});

test('a CSV keeps its figures and loses its names: only the columns a header names are replaced', () => {
  const csv = 'Name,Company,Region,Revenue\nMaria Thibodeaux,Egret Energy,South,4200000\nKedrin Olu,Bayou Freight,North,1350000\n';
  const r = scrub(csv);
  assert.equal(/Maria|Kedrin|Egret|Bayou/.test(r.text), false, r.text);
  assert.match(r.text, /South,4200000/);
  assert.match(r.text, /North,1350000/);
});

test('JSON keys and XML tags name their values', () => {
  const r = scrub('{"customer_id": "BOS-5679213", "Password Hash": "Sunset42$", "note": "ok"}\n<fpml:name>ZAPKGBLK884</fpml:name>');
  for (const v of ['BOS-5679213', 'Sunset42$', 'ZAPKGBLK884']) assert.equal(r.text.includes(v), false, r.text);
  assert.match(r.text, /"note": "ok"/);
});

test('the leak gate: no value of any entity survives anywhere in the output', () => {
  const r = scrub(MEMO + '\nP.S. thibodeaux and JOHN SMITH and 1234-5678-90 too.', { terms: 'Egret = ORG' });
  for (const e of r.entities) for (const v of e.values) assert.equal(survives(r.text, v) && v.length > 3, false, `${e.id} ${v}\n${r.text}`);
});

test('a word list line "= KEEP" leaves a value in, unless another line hides it', () => {
  const text = 'Heartland Freight Inc. wrote to Maria Thibodeaux. Maria said Heartland is late. Mail maria@heartlandfreight.example.';
  const first = scrub(text), r = scrub(text, { terms: 'Heartland Freight = KEEP' });
  assert.equal(r.text, 'Heartland Freight Inc. wrote to [PERSON_1]. [PERSON_1] said Heartland is late. Mail [EMAIL_1].');
  assert.deepEqual(r.left, ['Heartland Freight Inc', 'Heartland']);
  assert.deepEqual(r.residual, []);
  // hidden earlier in the session, left in from now on: the leak gate leaves it too
  for (const o of [{ terms: 'Heartland Freight = KEEP' }, { keep: [first.entities[0].key] }]) assert.match(scrub(text, { ...o, session: first.session }).text, /^Heartland Freight Inc\. .* Heartland is late/);
  assert.match(scrub(text, { session: first.session }).text, /^\[ORG_1\]/, 'and hidden again without it');
  for (const firm of ['Heartland Freight = ORG', 'heartland = ORG']) assert.doesNotMatch(scrub(text, { terms: `Heartland Freight = KEEP\n${firm}` }).text, /heartland/i, firm);
  // what to save for an entity: its full name, never a part another person may share
  assert.deepEqual(first.entities.map(keepWord), ['Heartland Freight Inc', 'Maria Thibodeaux', 'maria@heartlandfreight.example']);
  assert.equal(keepWord({ key: 'w:mariathibodeaux', values: ['Maria'] }), null);
});

test('keep: a value the user chose to leave in stays, and nothing else does', () => {
  const r = scrub('John Smith met Maria Thibodeaux.', { keep: ['John Smith'] });
  assert.match(r.text, /John Smith met \[PERSON_1\]/);
});

test('a model\'s findings are matched back into the text; made-up ones change nothing', () => {
  const r = scrub('The Bluebird project for Zephyrine Okafor-Lin is due.', { found: [{ text: 'Bluebird', type: 'PRIVATE' }, { text: 'Zephyrine Okafor-Lin', type: 'PERSON' }, { text: 'Not In The Text', type: 'PERSON' }] });
  assert.equal(r.text, 'The [PRIVATE_1] project for [PERSON_1] is due.');
});

test('placeholders in the output are never replaced again, and the text around them is untouched', () => {
  const t = 'Contact Maria at maria@x-corp.com or 225-555-0142.';
  const r = scrub(t);
  assert.equal(r.text, 'Contact [PERSON_1] at [EMAIL_1] or [PHONE_1].');
});

test('a Louisiana impact-study email: Cajun names, a lone surname, an industry company go; the economics stays', () => {
  const memo = `From: Remy Guidry <rguidry@techegroup.example>
Subject: Boudreaux Marine impact study - draft 2
Boudreaux Marine Services wants the impact of the expansion on Lafourche Parish. Employment rose 4.7% y/y in 2025Q3 (QCEW),
and FRED has the parish unemployment rate at 3.9%. Output multiplier 1.84, R^2 = 0.62, n = 148.
Mr. Boudreaux's cell is 985-555-0110. Comps: Cocodrie Shipyards. Thibodeaux said payroll is $41.2M. The Fed said rates hold.`;
  const r = scrub(memo);
  for (const gone of ['Remy', 'Guidry', 'rguidry', 'Boudreaux', 'Cocodrie', 'Thibodeaux', '0110']) assert.equal(r.text.includes(gone), false, `${gone} survived:\n${r.text}`);
  for (const kept of ['impact study', '2025Q3', 'QCEW', 'FRED', '4.7%', '3.9%', '1.84', 'R^2 = 0.62', 'n = 148', '$41.2M', 'The Fed said']) assert.ok(r.text.includes(kept), `${kept} was replaced:\n${r.text}`);
  assert.match(r.text, /\[PLACE_1\]/, 'the parish is a place, not a person');
  // a sentence end splits the company from the next sentence's surname
  assert.ok(Object.values(r.key.map).every((v) => !/\. \p{Lu}/u.test(v)), JSON.stringify(r.key.map));
  assert.match(r.text, /\[ORG_\d+\]\. \[PERSON_\d+\] said/, r.text);
  const s = scrub('To: Dr. Maria Thibodeaux, Egret Energy LLC. Maria, wire it to Pelham & Co. Ltd today.');
  assert.equal(s.text, 'To: Dr. [PERSON_1], [ORG_1]. [PERSON_1], wire it to [ORG_2] today.');
});

test('entity resolution: a shared word never merges two entities, and a place is not a person', () => {
  // two companies that share a word keep their own placeholders; the word alone is hidden as a third
  let r = scrub('Teche Consulting Group hired Teche Marine LLC. Teche Marine said yes, and Teche paid.');
  assert.equal(r.text, '[ORG_1] hired [ORG_2]. [ORG_2] said yes, and [ORG_3] paid.');
  // two Marias: the lone "Maria" is hidden but belongs to neither
  r = scrub('Maria Thibodeaux met Maria Lopez. Maria said hi. Thibodeaux left.');
  assert.equal(r.text, '[PERSON_1] met [PERSON_2]. [PERSON_3] said hi. [PERSON_1] left.');
  assert.equal(r.key.map.PERSON_3, 'Maria');
  // Morgan City is a place, even with a Morgan in the document
  r = scrub('Morgan City is where Maria Thibodeaux lives. Morgan Freeman called. Morgan said no.');
  assert.equal(r.text, 'Morgan City is where [PERSON_1] lives. [PERSON_2] called. [PERSON_2] said no.');
});

test('case and file numbers after a label, and the rest of the list; ratios and dates stay', () => {
  assert.equal(scrub('two applications (nos. 31706/10 and 33088/10) against').text, 'two applications (nos. [ID_1] and [ID_2]) against');
  assert.equal(scrub('Mix 250/500 of the stock; on 12/05 we met; ratio 3/4.').text, 'Mix 250/500 of the stock; on 12/05 we met; ratio 3/4.');
});

test('a session keeps each placeholder across documents, and its key restores answers about all of them', () => {
  const a = scrub('Dr. Maria Thibodeaux at Egret Energy LLC sent the memo. Call 504-555-0142.');
  const b = scrub('Maria asked Egret about Teche Consulting Group. Thibodeaux wants it by Friday; the point stands.', { session: a.session });
  assert.equal(b.text, '[PERSON_1] asked [ORG_1] about [ORG_2]. [PERSON_1] wants it by Friday; the point stands.');
  assert.deepEqual(b.counts, { PERSON: 1, ORG: 2 });
  assert.equal(restore('[PERSON_1] called [PHONE_1] for [ORG_2]', b.key), 'Maria Thibodeaux called 504-555-0142 for Teche Consulting Group');
});

test('a person and their company stay apart; a name inside a company name is the company', () => {
  assert.equal(scrub('Dr. Maria Thibodeaux of Egret Energy LLC called.').text, 'Dr. [PERSON_1] of [ORG_1] called.');
  assert.equal(scrub('She joined Bank of America Corp. and Johnson & Johnson Inc. then Ernst & Young LLP.').text, 'She joined [ORG_1]. and [ORG_2]. then [ORG_3].');
  assert.equal(scrub('John Smith Consulting LLC hired John Smith.').text, '[ORG_1] hired [PERSON_1].');
});

test('weakIds: an entity is thin only when every mention rests on one weak rule', async () => {
  const { weakIds } = await import('../src/node.js');
  assert.deepEqual(weakIds(scrub('To: Dr. Maria Thibodeaux. Maria, wire it.')), []);
  assert.deepEqual(weakIds(scrub('Spoke with Maria about it.')), ['PERSON_1']);
});

test('ids: a placeholder that was handed out never comes to stand for another value, and nothing is hidden by it', () => {
  const ids = new Map(), text = 'Dr. Maria Thibodeaux and Dr. Remy Guidry met Egret Energy LLC about Bluebird.';
  const terms = 'Bluebird = PRIVATE';
  assert.equal(scrub(text, { terms, ids }).text, 'Dr. [PERSON_1] and Dr. [PERSON_2] met [ORG_1] about [PRIVATE_1].');
  // the first person left in: the second keeps their number, where a plain run would call them PERSON_1
  const kept = scrub(text, { terms, ids, keep: ['Maria Thibodeaux'] });
  assert.equal(kept.text, 'Dr. Maria Thibodeaux and Dr. [PERSON_2] met [ORG_1] about [PRIVATE_1].');
  assert.deepEqual(Object.keys(kept.key.map).sort(), ['ORG_1', 'PERSON_2', 'PRIVATE_1']);
  // a word taken off the list is back in the text, which a session would not allow
  assert.equal(scrub(text, { ids }).text, 'Dr. [PERSON_1] and Dr. [PERSON_2] met [ORG_1] about Bluebird.');
  // another document: the same value keeps its number, a new one gets a number nobody had
  assert.equal(scrub('Dr. Claire Hebert wrote to Dr. Remy Guidry.', { ids }).text, 'Dr. [PERSON_3] wrote to Dr. [PERSON_2].');
});
