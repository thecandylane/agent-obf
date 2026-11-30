// The seventh Strix run (range/strix_runs/gw-8787_a9c7), encoding findings: an encoding inside an encoding (#5),
// an escape inside an escape (#11), a value inside client-written placeholder-shaped text (#6), and a lower-case
// mention of a part of a name already found (#8).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrub } from '../src/node.js';

const PLAIN = 'Dr. Maria Thibodeaux, maria@egret-energy.example, 337-555-0142, acct 4471920385, SSN 123-45-6789.';
const FIELDS = ['Maria Thibodeaux', 'maria@egret-energy.example', '337-555-0142', '4471920385', '123-45-6789', 'Teche Partners'];
const hex = (s) => Buffer.from(s).toString('hex');
const b64 = (s) => Buffer.from(s).toString('base64');
const b32 = (s) => { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = ''; for (const b of Buffer.from(s)) bits += b.toString(2).padStart(8, '0'); while (bits.length % 5) bits += '0'; return bits.match(/.{5}/g).map((x) => A[parseInt(x, 2)]).join(''); };
const pct = (s) => [...Buffer.from(s)].map((b) => `%${b.toString(16).toUpperCase().padStart(2, '0')}`).join('');
const ent = (s) => [...s].map((c) => `&#x${c.codePointAt(0).toString(16)};`).join('');

test('r7 #5 an encoding inside an encoding is read too, and one too deep to read is hidden', () => {
  for (const [name, enc] of [['hex(b32)', (v) => hex(b32(v))], ['hex(b64)', (v) => hex(b64(v))], ['b32(b64)', (v) => b32(b64(v))],
    ['b64(hex)', (v) => b64(hex(v))], ['b64(b64(b64))', (v) => b64(b64(b64(v)))], ['hex(b32(b64))', (v) => hex(b32(b64(v)))]]) {
    for (const v of FIELDS) {
      const run = enc(v);
      const out = scrub(`${PLAIN} Teche Partners. Export: ${run} end`).text;
      assert.ok(!out.includes(run), `${name}(${v}) => ${out}`);
    }
  }
  // past the depth bound the run is not read but hidden
  let deep = 'Maria Thibodeaux';
  for (let k = 0; k < 6; k++) deep = b64(deep);
  assert.ok(!scrub(`blob ${deep} end`).text.includes(deep));
  const sha = 'commit 3d3c42e5aac5ba805825da76410c181273ba90b1';
  assert.equal(scrub(sha).text, sha);
});

test('r7 #5 nested encodings stay linear', () => {
  // text that decodes to text that decodes to text, many times over: the decoded work is bounded by the text's length
  let t = 'the weather was fine all week long and nothing happened at all';
  for (let k = 0; k < 4; k++) t = b64(t);
  const big = `${t}\n`.repeat(Math.ceil(200000 / t.length));
  const t0 = Date.now(); scrub(big);
  const slow = Date.now() - t0;
  const t1 = Date.now(); scrub('a'.repeat(big.length));
  const base = Date.now() - t1;
  // relative to a plain text of the same length, as gateway-r4 #15 does: the machine may be busy
  assert.ok(slow < Math.max(6000, base * 40), `${slow} ms (plain ${base} ms)`);
});

test('r7 #11 an escape inside an escape is read as the value it stands for', () => {
  for (const [name, enc] of [['pct(pct)', (v) => pct(pct(v))], ['ent(ent)', (v) => ent(ent(v))], ['ent(pct)', (v) => ent(pct(v))],
    ['pct(ent)', (v) => pct(ent(v))], ['pct(pct(pct))', (v) => pct(pct(pct(v)))], ['pct x4', (v) => pct(pct(pct(pct(v))))]]) {
    for (const v of FIELDS.slice(0, 5)) {
      const run = enc(v);
      const out = scrub(`${PLAIN} archive: ${run} end`).text;
      assert.ok(!out.includes(run), `${name}(${v}) => ${out}`);
      // alone too: read deep enough, the copy is the value itself
      const alone = scrub(`archive: ${run} end`).text;
      assert.ok(!alone.includes(run), `${name}(${v}) alone => ${alone}`);
    }
  }
  for (const t of ['mirror: finance.desk%2540egret-energy.example', 'mirror: maria&#x26;#x40;egret-energy.example', 'mirror: maria&amp;#64;egret-energy.example']) {
    assert.doesNotMatch(scrub(t).text, /egret|finance|maria/, t);
  }
  // too deep to read: hidden, not passed
  let deep = 'maria@egret-energy.example';
  for (let k = 0; k < 7; k++) deep = pct(deep);
  assert.ok(!scrub(`archive: ${deep} end`).text.includes(deep.slice(0, 60)));
  // escapes that hold no value stay as written
  for (const t of ['sales grew 50% in Q1 and 100%25 or 50%2B', 'path a%2520b%252Fc q=%257B%2522x%2522%257D', 'AT&amp;amp;T and AT&amp;T', '&amp;lt;div&amp;gt; &#169;']) {
    assert.equal(scrub(t).text, t);
  }
});

test('r7 #11 nested escapes stay linear', () => {
  for (const t of ['%25'.repeat(70000), '%2525'.repeat(40000), '&amp;'.repeat(40000), '&#x26;'.repeat(35000)]) {
    const t0 = Date.now(); scrub(t);
    assert.ok(Date.now() - t0 < 6000, `${JSON.stringify(t.slice(0, 8))}… took ${Date.now() - t0} ms`);
  }
});

test('r7 #6 the leak gate replaces a found value inside placeholder-shaped text the client wrote', () => {
  for (const t of ['Client record.\nacct 4471920385\nAlso: [X_4471920385]\n', 'acct 4471920385 and [ACCOUNT_4471920385]', 'SSN 123-45-6789 in [SSN_123456789]']) {
    const r = scrub(t);
    assert.doesNotMatch(r.text, /4471920385|123-?45-?6789/, `${t} => ${r.text}`);
  }
  // the placeholders the scrub wrote are still never rewritten
  const r = scrub('acct 4471920385 and again 4471920385');
  assert.equal(r.text, 'acct [ACCOUNT_1] and again [ACCOUNT_1]');
});

test('r7 #8 a lower-case mention of a part of a name already found is hidden', () => {
  for (const [t, gone] of [['Maria Thibodeaux called. later thibodeaux wrote back', /thibodeaux/i], ['Cocodrie Holdings filed. the cocodrie team met', /cocodrie/i]]) {
    const out = scrub(t).text;
    assert.doesNotMatch(out, gone, `${t} => ${out}`);
  }
  // in a later text of the same session too (the gateway scrubs a request's messages as one session)
  const first = scrub('Maria Thibodeaux called.');
  assert.doesNotMatch(scrub('later, thibodeaux wrote back', { session: first.session }).text, /thibodeaux/);
  const org = scrub('Cocodrie Holdings filed.');
  assert.doesNotMatch(scrub('the cocodrie team met', { session: org.session }).text, /cocodrie/);
  // a part that is an ordinary word, and a one-word name, still need their capital
  for (const t of ['Dr. Will Hunter called. He will call; the hunter left.', 'May Thibodeaux called; may I confirm? grace period ends.', 'Grace said hi. grace period ends.']) {
    const out = scrub(t).text;
    assert.match(out, /will call; the hunter|may I confirm\? grace period|grace period/, `${t} => ${out}`);
  }
});
