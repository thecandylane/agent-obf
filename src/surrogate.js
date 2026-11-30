// Surrogates: consistent, realistic stand-ins instead of [PERSON_1]. Maria Thibodeaux becomes, say, Claire Hebert
// everywhere, with the first and last name mapped separately so a model that shortens her to "Claire" still
// restores. Models write more natural text about people with names, and the output doubles as demo or test data.
// Stand-ins never repeat a word of any real value in the document, and the same key always gives the same ones.
import { nameLists } from './names.js';
import { restore, linkZones, inZones } from './engine.js';

const ORG_TAIL = /(?:\s+(?:&\s+)?(?:inc|incorporated|llc|ltd|limited|corp|corporation|co|company|group|partners|holdings|associates|consulting|capital|bank|trust|fund|foundation|energy|marine|services|solutions|technologies|systems|industries|international|shipyards?|fabrication|offshore)\.?)+$/i;

function rng(seed) { // mulberry32 over a string's hash
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => { h |= 0; h = (h + 0x6d2b79f5) | 0; let t = Math.imul(h ^ (h >>> 15), 1 | h); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const cap = (w) => w.replace(/(^|[-'])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
const shape = (v, r) => v.replace(/\d/g, () => String(Math.floor(r() * 10))).replace(/[A-Z]/g, () => String.fromCharCode(65 + Math.floor(r() * 26))).replace(/[a-z]/g, () => String.fromCharCode(97 + Math.floor(r() * 26)));

/**
 * Stand-ins for a scrub's result. Returns { text, map: { id: stand-in }, pairs: [[stand-in, real], ...] }; give
 * `pairs` to restoreSurrogates() to put the real values back in an answer.
 */
export function surrogates(result, { seed = '' } = {}) {
  const lists = nameLists();
  if (!lists) throw new Error('name lists not loaded');
  const realWords = new Set(result.entities.flatMap((e) => e.values.join(' ').toLowerCase().split(/[^\p{L}]+/u)));
  const r = rng(seed + JSON.stringify(Object.keys(result.key.map)));
  const pick = (arr) => { for (;;) { const w = arr[Math.floor(r() * arr.length)]; if (!realWords.has(w) && w.length > 2) { realWords.add(w); return cap(w); } } };
  const map = {}, pairs = [];
  for (const e of result.entities) {
    const real = result.key.map[e.id];
    let fake;
    if (e.type === 'PERSON') {
      const parts = real.split(/\s+/).filter((w) => /\p{L}{2}/u.test(w));
      const first = pick(lists.first), last = pick(lists.last);
      fake = parts.length >= 2 ? `${first} ${last}` : (lists.last.includes(parts[0]?.toLowerCase()) && !lists.first.includes(parts[0]?.toLowerCase()) ? last : first);
      if (parts.length >= 2) pairs.push([first, parts[0]], [last, parts[parts.length - 1]]);
    } else if (e.type === 'ORG') {
      const tail = real.match(ORG_TAIL)?.[0] ?? ' Group';
      fake = `${pick(lists.last)}${tail}`;
      const head = real.replace(ORG_TAIL, '');
      if (head !== real) pairs.push([fake.replace(ORG_TAIL, ''), head]);
    } else if (e.type === 'EMAIL') {
      fake = `${pick(lists.first).toLowerCase()}.${pick(lists.last).toLowerCase()}@example.com`;
    } else if (e.type === 'PHONE') {
      // every digit random, then the line made one of the fictional 555-0100 to 555-0199: keeping the real area code
      // and exchange left eight of a ten-digit number's digits in the stand-in
      fake = real.replace(/\d/g, () => String(Math.floor(r() * 10))).replace(/\d{3}([^\d]*)\d{4}$/, (m, sep) => `555${sep}01${String(Math.floor(r() * 100)).padStart(2, '0')}`);
      if (fake === real) fake = shape(real, r);
    } else if (e.type === 'PLACE') {
      fake = `${pick(lists.last)}${real.match(/\s+(?:County|Parish|City|Township|Borough)$/)?.[0] ?? ' City'}`;
    } else if (e.type === 'ADDRESS') {
      fake = `${1 + Math.floor(r() * 9000)} ${pick(lists.last)} St`;
    } else if (['URL', 'DOMAIN'].includes(e.type)) {
      fake = `https://${pick(lists.last).toLowerCase()}.example`;
    } else if (['SECRET', 'PRIVATE'].includes(e.type)) {
      fake = `[${e.id}]`; // no realistic stand-in for a password or a private word: keep the placeholder
    } else {
      fake = shape(real, r); // account, card, ID and other numbers keep their shape
    }
    map[e.id] = fake;
    if (fake !== `[${e.id}]`) pairs.push([fake, real]);
  }
  pairs.sort((a, b) => b[0].length - a[0].length);
  const text = result.text.replace(/\[([A-Z][A-Z_]*?_\d+)\]/g, (m, id) => map[id] ?? m);
  return { text, map, pairs };
}

/** Put the real values back in an answer that uses the stand-ins (and any placeholders that were kept). */
export function restoreSurrogates(answer, pairs, key, { links = false } = {}) {
  const text = String(answer);
  if (!pairs.length) return key ? restore(text, key, { links }) : text;
  // one pass, longest stand-in first; inside a link or address the stand-in stays (see restore in engine.js)
  const real = new Map(pairs);
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${[...real.keys()].sort((a, b) => b.length - a.length).map((f) => f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}\\p{N}])`, 'gu');
  const inLink = inZones(links ? [] : linkZones(text));
  const out = text.replace(re, (m, at) => (inLink(at) ? m : real.get(m)));
  return key ? restore(out, key, { links }) : out;
}
