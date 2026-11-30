// The fifth Strix pentest (range/strix_runs/gw-8787_110f): text folding and decoding. Invisible format and control
// characters (#1), base64 wrapped over lines or glued to a word (#3), \u escapes read wrongly (#9), HTML names and
// quoted-printable in the document readers (#13), and look-alike digits outside the BMP that shifted spans (#16).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrub, restore } from '../src/node.js';
import { fold } from '../src/fold.js';
import { extract } from '../src/docs.js';

const T = 'Cocodrie Holdings = CLIENT\nTeche Partners = CLIENT';
const hides = (text, gone) => { const out = scrub(text, { terms: T }).text; assert.ok(!out.includes(gone), `${JSON.stringify(text)} => ${out}`); };
const b64 = (s) => Buffer.from(s).toString('base64');

test('r5 #1 every format character and control folds away, and the span still covers the value', () => {
  const invisible = [];
  for (let c = 0; c <= 0x10ffff; c++) {
    const ch = String.fromCodePoint(c);
    if (/^[\p{Cf}\p{Cc}]$/u.test(ch) && !'\t\n\r\v\f\x85'.includes(ch)) invisible.push(ch);
  }
  for (const ch of invisible) assert.equal(fold(`Mar${ch}ia`).folded, 'Maria', `U+${ch.codePointAt(0).toString(16)}`);
  for (const ch of '\v\f\x85') assert.equal(fold(`a${ch}b`).folded, 'a\nb'); // line breaks to a reader: kept as one
  for (const ch of ['\u0600', '\ufff9', '\u{13430}', '\u{110bd}', '\0', '\x9f', '\u06dd']) {
    assert.equal(scrub(`Mar${ch}ia Thibodeaux is here`).text, '[PERSON_1] is here');
    hides(`the Coco${ch}drie Holdings file`, 'drie');
    hides(`call 337${ch}-555-0142`, '555-0142');
    hides(`acct 447${ch}1920385`, '1920385');
    hides(`SSN 123${ch}-45-6789`, '45-6789');
  }
  const r = scrub('Mar\u0600ia Thibodeaux');
  assert.equal(restore(r.text, r.key), 'Mar\u0600ia Thibodeaux');
});

test('r5 #3 base64 wrapped over lines, or glued to a word, is decoded', () => {
  const rec = b64('Dr. Maria Thibodeaux, maria@egret-energy.example, SSN 123-45-6789');
  const wrap = (n) => rec.match(new RegExp(`.{1,${n}}`, 'g')).join('\n');
  for (const t of [wrap(8), wrap(76), wrap(16).replace(/\n/g, '\r\n'), `record:\n  ${wrap(12).replace(/\n/g, '\n  ')}\nThanks`, `${wrap(8)}\nSincerely\nRegards`]) {
    const out = scrub(t).text;
    for (const line of rec.match(/.{1,8}/g).slice(1, -1)) assert.ok(!out.includes(line), `${JSON.stringify(t)} => ${out}`);
  }
  for (const glue of ['x', 'ab', 'xyz', 'abcd', 'Hello']) {
    const t = `${glue}${b64('Maria Thibodeaux')}`;
    assert.ok(scrub(t).text !== t, t);
  }
  // not base64 of text: left alone
  for (const t of ['commit 9fceb02d0ae598e95dc970b74767f19372d61af8 landed', 'internationalization\nconfigurations\nmiscellaneous'])
    assert.equal(scrub(t).text, t);
});

test('r5 #9 \\u escapes read as the language reads them', () => {
  assert.equal(fold('Mar\\u0069a').folded, 'Maria');
  assert.equal(fold('Mar\\u{69}a').folded, 'Maria');
  assert.equal(fold('\\u{1F600}').folded, '\u{1F600}');
  hides('Mar\\u0069a Thibodeaux', 'Thibodeaux');
  hides('Mar\\u{69}a Thibodeaux', 'Thibodeaux');
  hides('maria\\u0040egret-energy.example', 'egret-energy');
  hides('123-\\u00345-6789', '6789');
  hides('337-5\\u00355-0142', '0142');
});

test('r5 #13 HTML names and quoted-printable bodies are read as the letters they stand for', async () => {
  hides('Client: Mar&iacute;a Thibodeaux, 337-555-0142', 'Thibodeaux');
  assert.equal(fold('&constructor;').folded, '&constructor;');
  assert.equal(scrub('AT&amp;T and 100% sure').text, 'AT&amp;T and 100% sure');
  const html = await extract(Buffer.from('<html><body><p>Client: Mar&iacute;a Thibodeaux &mdash; Cocodrie&nbsp;Holdings &constructor;</p></body></html>'), 'a.html');
  assert.equal(html.text, 'Client: Mar\u00eda Thibodeaux \u2014 Cocodrie\u00a0Holdings &constructor;\n');
  const eml = 'From: Teche Partners <office@egret-energy.example>\r\nContent-Type: text/plain; charset="utf-8"\r\n'
    + 'Content-Transfer-Encoding: quoted-printable\r\n\r\nClient Mar=C3=ADa Thibo=\r\ndeaux called, 337-555-0142, 3=3D3.\r\n';
  const { text } = await extract(Buffer.from(eml), 'memo.eml');
  assert.match(text, /Client Mar\u00eda Thibodeaux called, 337-555-0142, 3=3\./);
  assert.match(text, /^From: Teche Partners/);
  // a multipart mail: only the quoted-printable part is decoded
  const multi = 'From: a@egret-energy.example\nContent-Type: multipart/alternative; boundary="b1"\n\n--b1\nContent-Type: text/plain\n\nkeep =41 as is\n--b1\n'
    + 'Content-Type: text/html\nContent-Transfer-Encoding: quoted-printable\n\n<p>Mar=C3=ADa Thibodeaux</p>\n--b1--\n';
  const m = (await extract(Buffer.from(multi), 'memo.eml')).text;
  assert.match(m, /keep =41 as is/);
  assert.match(m, /<p>Mar\u00eda Thibodeaux<\/p>/);
  hides(m, 'Thibodeaux');
  const t0 = Date.now();
  await extract(Buffer.from('Content-Transfer-Encoding: quoted-printable\n'.repeat(50000)), 'x.eml');
  assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0} ms`);
});

test('r5 #16 look-alike digits outside the BMP keep spans on the value', () => {
  const A = String.fromCodePoint(0x118ca); // Warang Citi, drawn like 3
  for (const [t, digits] of [[`acct ${A.repeat(6)}4471920385 is open`, '920385'], [`acct ${A.repeat(10)}447192038512345 is open`, '2038512345'],
    [`SSN ${A.repeat(4)}12-34-5678 on file`, '5678'], [`acct 4471${A.repeat(4)}920385 is open`, '0385'], [`ref ${A.repeat(6)}4471920385 and 123-45-6789`, '6789']]) {
    const r = scrub(t);
    assert.ok(!r.text.includes(digits) && !/\d{3}/.test(r.text), `${t} => ${r.text}`);
    assert.equal(restore(r.text, r.key), t);
  }
});
