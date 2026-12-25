// Text folded for matching, with a map back to the original. Ported from ref-radar's secrets.ts (round 83 and 4):
// NFKC makes fullwidth and styled letters plain, look-alike Cyrillic, Greek, Armenian and Cherokee letters become the
// Latin ones they imitate, invisible characters fold to nothing, and every folded unit remembers where its character
// started in the original. Added here: digits from every script become ASCII digits, and the many dashes become "-",
// so 1２3–45‐6789 and ٣٤٥ read as numbers do.

const CONFUSABLE = new Map(
  ('430:a 435:e 43e:o 440:p 441:c 443:y 445:x 455:s 456:i 458:j 501:d 4bb:h 51b:q 51d:w 4cf:l 43a:k ' +
    '410:A 412:B 415:E 41a:K 41c:M 41d:H 41e:O 420:P 421:C 422:T 423:Y 425:X 405:S 406:I 408:J ' +
    '3b1:a 3b5:e 3b9:i 3ba:k 3bd:v 3bf:o 3c1:p 3c4:t 3c5:u 3c7:x ' +
    '391:A 392:B 395:E 396:Z 397:H 399:I 39a:K 39c:M 39d:N 39f:O 3a1:P 3a4:T 3a5:Y 3a7:X 131:i 251:a 261:g ' +
    '585:o 57d:u 570:h 578:n 566:q 581:g 575:j 192:f ' +
    '1d00:a 299:b 1d04:c 1d05:d 1d07:e a730:f 262:g 29c:h 26a:i 1d0a:j 1d0b:k 29f:l 1d0d:m 274:n 1d0f:o 1d18:p ' +
    'a7af:q 280:r a731:s 1d1b:t 1d1c:u 1d20:v 1d21:w 28f:y 1d22:z ' +
    '13aa:A 13f4:B 13df:C 13a0:D 13ac:E 13c0:G 13bb:H 13a5:i 13ab:J 13e6:K 13de:L 13b7:M 13c3:Z 13e2:P 13da:S 13a2:T ' +
    '13d9:V 13b3:W 13cf:b 13a9:y')
    .split(' ').flatMap((p) => {
      const [cp, ch] = [parseInt(p, 16), p.slice(p.indexOf(':') + 1)];
      return cp >= 0x13a0 && cp <= 0x13ef ? [[cp, ch], [cp - 0x13a0 + 0xab70, ch.toLowerCase()]] : [[cp, ch]];
    }),
);

import { LETTERS, DIGITS as DIGIT_LIKE } from './confusables.js';

// Unicode's own look-alike list (confusables.txt, UTS #39) for everything the hand table above does not name: a
// Coptic Ⲏ reads as H. Letters drawn like digits (Cyrillic З for 3) are kept apart: they only count inside numbers.
const UNICODE_LETTER = new Map(LETTERS.split(' ').map((e) => [parseInt(e.slice(0, -1), 36), e.slice(-1)]));
export const LOOKS_LIKE_DIGIT = new Map(DIGIT_LIKE.split(' ').map((e) => [parseInt(e.slice(0, -1), 36), e.slice(-1)]));

// Every format and control character too: Unicode leaves some format characters out of Default_Ignorable (the Arabic
// number signs, the interlinear annotation anchors), and none of them, nor a NUL, shows to a reader. Vertical tab, form
// feed and NEL break the line; tab is a space, and newline and return stay.
const IGNORABLE = /^[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}]$/u;
// blanks that are not spaces to Unicode but render as one: Braille blank, the Hangul fillers
const BLANK = new Set([0x2800, 0x3164, 0xffa0, 0x115f, 0x1160]);
const DASH = /^[‐-―⸺⸻−﹘﹣－⁃]$/u;
const SPACE = /^[\p{Zs}\t]$/u;

// Every decimal digit in Unicode sits in a run of ten that starts at its zero, so a digit's value is its distance
// from the run's start. Built once, on first use: about 700 digits.
let DIGITS = null;
function digit(cp) {
  if (!DIGITS) {
    DIGITS = new Map();
    for (let c = 0x80; c < 0x1fc00; c++) {
      if (/^\p{Nd}$/u.test(String.fromCodePoint(c)) && !DIGITS.has(c)) {
        for (let k = 0; k < 10; k++) DIGITS.set(c + k, String(k));
        c += 9;
      }
    }
  }
  return DIGITS.get(cp);
}

/** One character folded: '' for an invisible one, else its plain Latin, ASCII-digit, '-' or ' ' form. Case is kept. */
export function foldChar(ch) {
  if (ch === '\v' || ch === '\f' || ch === '\x85') return '\n';
  if (ch < '\x80') return ch === '\t' ? ' ' : ch >= ' ' && ch !== '\x7f' || ch === '\n' || ch === '\r' ? ch : '';
  if (IGNORABLE.test(ch) || BLANK.has(ch.codePointAt(0))) return '';
  if (DASH.test(ch)) return '-';
  if (SPACE.test(ch)) return ' ';
  const cp = ch.codePointAt(0);
  const d = digit(cp);
  if (d) return d;
  return [...ch.normalize('NFKC')].map((c) => { const p = c.codePointAt(0); return p < 0x80 ? c : CONFUSABLE.get(p) ?? digit(p) ?? UNICODE_LETTER.get(p) ?? c; }).join('')
    .normalize('NFKD').replace(/\p{M}/gu, ''); // accents off: José reads as Jose
}

/**
 * The text folded, and for each UTF-16 unit of it, where in the original its character starts (`from`, one longer
 * than `folded`, ending at text.length). A match [a, b) in `folded` is the original span [from[a], end(b)).
 */
// Escapes a reader decodes without thinking, read as the character they stand for: &#64; &#x40; &commat; \u0040 \x40
// %40. One escape is enough: maria&#64;egret-energy.example is an address. \uXXXX is four digits exactly and \u{...} one
// to six, as JavaScript and JSON read them: \u0069a is "ia".
const ESCAPE = /&#[xX]([0-9a-fA-F]{1,6});|&#(\d{1,7});|&([A-Za-z][A-Za-z0-9]{1,31});|\\u\{([0-9a-fA-F]{1,6})\}|\\u([0-9a-fA-F]{4})|\\x([0-9a-fA-F]{2})|%([2-7][0-9a-fA-F])/y;
// HTML's names: the Latin-1 signs, every accented Latin letter by its letter and accent (&eacute; &Scaron; &Lcaron;), the
// letters that do not decompose, and the punctuation that sits in names and addresses. Left encoded, Mar&iacute;a is
// not a name. The document readers decode with the same table.
const ACCENT = { '\u0300': 'grave', '\u0301': 'acute', '\u0302': 'circ', '\u0303': 'tilde', '\u0304': 'macr', '\u0306': 'breve', '\u0307': 'dot',
  '\u0308': 'uml', '\u030a': 'ring', '\u030b': 'dblac', '\u030c': 'caron', '\u0327': 'cedil', '\u0328': 'ogon' };
export const ENTITY = Object.fromEntries('nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest'
  .split(' ').map((n, i) => [n, String.fromCharCode(160 + i)]));
for (let c = 0xc0; c < 0x1f00; c = c === 0x24f ? 0x1e00 : c + 1) {
  const ch = String.fromCharCode(c), d = ch.normalize('NFD');
  if (d.length === 2 && ACCENT[d[1]] && /[A-Za-z]/.test(d[0])) ENTITY[d[0] + ACCENT[d[1]]] ??= ch;
}
Object.assign(ENTITY, Object.fromEntries(Object.entries({ AElig: 198, ETH: 208, times: 215, Oslash: 216, THORN: 222, szlig: 223, aelig: 230, eth: 240, divide: 247,
  oslash: 248, thorn: 254, Dstrok: 272, dstrok: 273, Hstrok: 294, hstrok: 295, imath: 305, inodot: 305, IJlig: 306, ijlig: 307, kgreen: 312, Lmidot: 319,
  lmidot: 320, Lstrok: 321, lstrok: 322, napos: 329, ENG: 330, eng: 331, OElig: 338, oelig: 339, Tstrok: 358, tstrok: 359, fnof: 402, ensp: 0x2002,
  emsp: 0x2003, thinsp: 0x2009, zwnj: 0x200c, zwj: 0x200d, lrm: 0x200e, rlm: 0x200f, ndash: 0x2013, mdash: 0x2014, lsquo: 0x2018, rsquo: 0x2019,
  sbquo: 0x201a, ldquo: 0x201c, rdquo: 0x201d, bdquo: 0x201e, bull: 0x2022, hellip: 0x2026, prime: 0x2032, Prime: 0x2033, lsaquo: 0x2039,
  rsaquo: 0x203a, euro: 0x20ac, trade: 0x2122, minus: 0x2212 }).map(([n, c]) => [n, String.fromCodePoint(c)])),
{ commat: '@', period: '.', hyphen: '-', dash: '-', lowbar: '_', num: '#', plus: '+', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", colon: ':', sol: '/', bsol: '\\' });
function unescape(text, i) {
  const c = text.charCodeAt(i);
  if (c !== 38 && c !== 92 && c !== 37) return null; // & \ %
  ESCAPE.lastIndex = i;
  const m = ESCAPE.exec(text);
  if (!m) return null;
  const hex = m[1] ?? m[4] ?? m[5] ?? m[6] ?? m[7];
  const cp = hex ? parseInt(hex, 16) : m[2] ? +m[2] : null;
  const ch = m[3] ? (Object.hasOwn(ENTITY, m[3]) ? ENTITY[m[3]] : null) : cp != null && cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : null;
  return ch == null ? null : [ch, m[0].length];
}

// Inline markup a reader does not see, read as nothing (<b>Coco</b>drie is Cocodrie), and a line-level tag as a space.
// Only for detection (scrub's fold): link zones need the tags.
const MARKUP = /<\/?(?:(b|i|u|em|strong|span|a|font|mark|s|small|big|sup|sub|ins|del|code|kbd|abbr|q|cite|dfn|var|samp|wbr)|br|p|div|li|tr|td|th|h[1-6]|ul|ol|table|tbody|thead|blockquote|pre|section|article|header|footer)\b[^<>]{0,500}>/iy;
function markup(text, i) {
  if (text.charCodeAt(i) !== 60) return null; // <
  MARKUP.lastIndex = i;
  const m = MARKUP.exec(text);
  return m ? [m[1] ? '' : ' ', m[0].length] : null;
}

/**
 * Whether the dash at text[at..end) parts two words though no space stands beside it: an em dash ("The firm—Egret Energy
 * LLC—pays"), or an en dash next to a word in lower case ("the buyer–Teche Marine"). It then reads as one with spaces.
 * Smith–Jones stays one name, and 225—555—0142 one number.
 */
function parting(text, at, end, ch) {
  if (!'–—―⸺⸻'.includes(ch)) return false;
  const before = text.slice(Math.max(0, at - 40), at), after = text.slice(end, end + 2);
  if (!/\S$/.test(before) || !/^[^\s\p{Nd}]/u.test(after)) return false;
  return ch !== '–' || (/\p{L}$/u.test(before) && /^\p{Ll}/u.test(after)) || (/(?<![\p{L}\p{N}'’-])\p{Ll}[\p{L}'’]*$/u.test(before) && /^\p{L}/u.test(after));
}

export function fold(text, { markup: tags = false } = {}) {
  const parts = [];
  const from = [];
  const to = []; // where each folded unit's source ends in the original (an escape is several characters)
  for (let at = 0; at < text.length;) {
    const esc = (tags && markup(text, at)) || unescape(text, at);
    const ch = esc ? esc[0] : String.fromCodePoint(text.codePointAt(at));
    const len = esc ? esc[1] : ch.length;
    const f = esc && esc[0] === '' ? '' : parting(text, at, at + len, ch) ? ' - ' : foldChar(ch);
    for (let k = 0; k < f.length; k++) { from.push(at); to.push(at + len); }
    parts.push(f);
    at += len;
  }
  from.push(text.length);
  return { folded: parts.join(''), from, to, text };
}

/** The original span for a match [a, b) in a fold: it starts where folded unit a came from and ends after unit b - 1's character. */
export function span(f, a, b) {
  if (f.to) return [f.from[a], f.to[b - 1]];
  const last = f.from[b - 1];
  return [f.from[a], last + (f.text.codePointAt(last) > 0xffff ? 2 : 1)];
}

/** The folded text with its tabs, which fold() writes as spaces: they part the columns of a table pasted from a sheet. */
export const withTabs = (f) => (f.text.includes('\t') ? f.folded.replace(/ /g, (c, i) => (f.text[f.from[i]] === '\t' ? '\t' : c)) : f.folded);

/**
 * Where the columns of a table part, in the folded text: Map(start of the blank => its end). A tab parts two columns. So
 * do two spaces or more right above or below others, one of the two blanks three wide or more, as in the text of a PDF,
 * or with three lines that go on at the same place; spaces alone do not, since a justified line may hold "Teche   Marine LLC".
 */
export function columnGaps(f) {
  if (f.gaps) return f.gaps;
  f.gaps = new Map();
  const text = withTabs(f);
  if (!/\t| {2}/.test(text)) return f.gaps;
  const all = [];
  let above = [], at = 0, empty = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) { if (++empty > 1) above = []; }
    else {
      const own = [...line.matchAll(/(?<=\S)(?:[ \t]{2,}|\t)(?=\S)/g)].map((m) => ({ a: m.index, b: m.index + m[0].length, at, parts: m[0].includes('\t') }));
      for (let i = 0, j = 0; i < above.length && j < own.length;) {
        const x = above[i], y = own[j];
        if (Math.min(x.b, y.b) - Math.max(x.a, y.a) >= 2 && Math.max(x.b - x.a, y.b - y.a) >= 3) x.parts = y.parts = true;
        if (x.b === y.b) { y.up = x; if (x.up) y.parts = x.parts = x.up.parts = true; }
        if (x.b < y.b) i++; else j++;
      }
      for (const g of own) all.push(g);
      above = own;
      empty = 0;
    }
    at += line.length + 1;
  }
  for (const g of all) if (g.parts) f.gaps.set(g.at + g.a, g.at + g.b);
  return f.gaps;
}

/**
 * fold(), then fold() again on its own output while that still changes, up to DEEP more times: an escape inside an
 * escape (%2540, &#x26;#x34;0, &amp;#64;) reads as the character it stands for, and the maps still point into the
 * original text. `deeper`: the original spans of escapes still left after the last pass, for the caller to hide.
 */
const DEEP = 4;
export function deepFold(text, opts) {
  let f = fold(text, opts);
  for (let k = 0; k <= DEEP && /[%&\\<]/.test(f.folded); k++) {
    const g = fold(f.folded, opts);
    if (g.folded === f.folded) break;
    if (k === DEEP) {
      // past the bound: the escapes the next pass would read, joined into runs
      const deeper = [];
      for (let i = 0; i < g.folded.length; i++) {
        if (g.to[i] - g.from[i] < 2 || !'%&\\'.includes(f.folded[g.from[i]])) continue;
        const [a, b] = span(f, g.from[i], g.to[i]);
        const last = deeper[deeper.length - 1];
        if (last && a <= last[1]) last[1] = Math.max(last[1], b); else deeper.push([a, b]);
      }
      return { ...f, deeper };
    }
    f = { folded: g.folded, from: g.from.map((i) => f.from[i]), to: g.to.map((e) => f.to[e - 1]), text };
  }
  return { ...f, deeper: [] };
}

/** A value folded for comparing: lower case, letters and digits only. */
export const key = (s) => fold(s).folded.toLowerCase().replace(/[^a-z0-9]+/g, '');

// In a number, letters drawn like digits read as those digits: ЗЗ7-555-0142, l23-45-6789, 447l92O385. Only a run
// that is mostly digits already counts, so words are left alone. Takes a fold and returns one: a look-alike outside the
// BMP is two UTF-16 units read as one digit, so the maps are rebuilt with the text (spans from a shifted text missed
// the end of the number).
const ASCII_DIGIT_LIKE = { O: '0', o: '0', I: '1', l: '1', '|': '1', B: '8' };
const UNIT = `(?:(?<=[0-9OoIlB])\\|(?=[0-9OoIlB])|[0-9OoIlB${[...LOOKS_LIKE_DIGIT.keys()].map((c) => String.fromCodePoint(c).replace(/[\\\]^-]/g, '\\$&')).join('')}])`; // a | only between digits: "555-0281 | 2 days" is a table
const NUMBERISH = new RegExp(`(?<![\\p{L}\\p{N}])${UNIT}(?:[\\s.()\\/_-]{0,2}${UNIT}){5,}(?![\\p{L}\\p{N}])`, 'gu');
export function digitFold(f) {
  const from = [], to = [];
  let last = 0;
  const copy = (a, b) => { for (let i = a; i < b; i++) { from.push(f.from[i]); to.push(f.to[i]); } };
  const folded = f.folded.replace(NUMBERISH, (run, at) => {
    const units = [...run.replace(/[\s.()\/_-]/g, '')];
    const real = units.filter((c) => c >= '0' && c <= '9').length;
    const like = (c) => ASCII_DIGIT_LIKE[c] ?? LOOKS_LIKE_DIGIT.get(c.codePointAt(0));
    if (real < 4 || real + units.filter(like).length !== units.length || real / units.length < 0.6) return run;
    copy(last, at);
    let out = '';
    for (const c of run) {
      const d = c >= '0' && c <= '9' ? c : like(c) ?? c;
      for (let k = 0; k < d.length; k++) { from.push(f.from[at]); to.push(f.to[at]); }
      out += d;
      at += c.length;
    }
    last = at;
    return out;
  });
  if (folded === f.folded) return f;
  copy(last, f.folded.length);
  from.push(f.text.length);
  return { ...f, folded, from, to };
}

/**
 * A text file's bytes as text: { text, note }. A byte-order mark says UTF-8 or UTF-16; UTF-16 without one shows in
 * its NUL bytes (every other byte, for Latin text); bytes that are not UTF-8 are Windows-1252, which is what Windows
 * tools write. Anything but UTF-8 is noted, so a misread is never silent; NULs left after that (UTF-32, a binary
 * file) refuse the file, since values split by NULs match nothing and would pass unscrubbed.
 */
export function decodeText(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const dec = (enc, fatal = false) => new TextDecoder(enc, { fatal }).decode(b);
  let text, note;
  if (b[0] === 0xff && b[1] === 0xfe) text = dec('utf-16le');
  else if (b[0] === 0xfe && b[1] === 0xff) text = dec('utf-16be');
  else if (!(b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf)) {
    let even = 0, odd = 0;
    const n = Math.min(b.length, 65536) & ~1;
    for (let i = 0; i < n; i += 2) { if (!b[i]) even++; if (!b[i + 1]) odd++; }
    if (odd > n / 8 && even < odd / 8) text = dec('utf-16le');
    else if (even > n / 8 && odd < even / 8) text = dec('utf-16be');
  }
  if (text != null) note = 'the file is UTF-16; it was read as such';
  else try { text = dec('utf-8', true); } catch {
    text = dec('windows-1252');
    note = 'the file is not UTF-8; it was read as Windows-1252, so check its accented letters';
  }
  if (text.includes('\0')) throw new Error('the file holds NUL bytes (binary, or an encoding such as UTF-32 that agent-obf does not read), so it was not read');
  return { text, note };
}
