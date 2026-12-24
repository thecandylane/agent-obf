// scrub(): find what identifies people and organizations, replace each with a placeholder that stays the same for the
// same thing everywhere ([PERSON_1], [ORG_2]), then check the result: every value found, every part of every name and
// every number is looked for again in the output, through the same folding, and replaced if it survived (the leak gate).
// restore(): put the real values back into an answer that uses the placeholders. The key never leaves the caller.

import { fold, deepFold, span, key, digitFold } from './fold.js';
import { CATEGORIES, detectPatterns, isRole } from './patterns.js';
import { detectNames, detectHandles, detectStrict, nameParts, isNamePart, isOrdinaryWord, beforePlace } from './names.js';
import { isHeadingWord } from './patterns.js';
import { termMatcher, parseTermList } from './terms.js';
import { detectStructured, transcriptSpeakers } from './structure.js';
import { NICKNAMES } from './nicknames.js';
import { widen } from './widen.js';

export { CATEGORIES };

// When spans overlap, the union is replaced and named after the stronger type
const PRIORITY = { SECRET: 10, SSN: 9, CARD: 9, IBAN: 9, PASSPORT: 9, LICENSE: 9, TAX_ID: 9, ROUTING: 8.5, ACCOUNT: 8.5, EMAIL: 8, PHONE: 8,
  ADDRESS: 7, COORD: 7, URL: 7, IP: 7, MAC: 7, DOB: 7, PERSON: 6, PRIVATE: 6, ORG: 5, PLACE: 5, LOCATION: 5, HANDLE: 5, ID: 4, DOMAIN: 4, DATE: 2, AGE: 2, NAME: 1 };
const KNOWN = { term: 2, session: 1 };
// NAME: a word strict mode hid for looking like a name; any other rule's type for the same words wins
const WORDY = new Set(['NAME', 'PERSON', 'ORG', 'PRIVATE', 'PLACE', 'LOCATION', 'PROJECT', 'PRODUCT', 'HANDLE']);
const NUMERIC = new Set(['SSN', 'CARD', 'IBAN', 'ROUTING', 'ACCOUNT', 'PHONE', 'TAX_ID', 'ID', 'PASSPORT', 'LICENSE']);
const MAIL_HOSTS = new Set(['gmail', 'googlemail', 'yahoo', 'ymail', 'outlook', 'hotmail', 'live', 'msn', 'icloud', 'me', 'mac', 'aol',
  'proton', 'protonmail', 'pm', 'gmx', 'mail', 'zoho', 'comcast', 'att', 'verizon', 'cox', 'charter', 'example', 'company', 'domain']);
const PLACEHOLDER = /\[([A-Z][A-Z_]*?)_(\d+)\]/g;

// a job title written in capitals: CFO, CIO, SVP, AVP. Not GM, MD or PA: Renata Fields (GM) works for General Mills
const ROLE = /^(?:C[A-Z]O|[A-Z]{0,2}VP|CPA|ESQ|PHD|MBA)$/;
// Acronyms a model takes for a person's name (Pay by ACH), and a bare number (the 14 of "14 March"). Only these: any other short capitals may be a company's
// (RJ for Raymond James), and a model's find is never dropped for being short.
const NOT_NAME = new Set('ACH APR ATM EIN EOD ETA FAQ FYI IRS ITIN KPI LLC LLP NDA PDF PIN ROI SOW SSN USD VAT'.split(' '));
// a label a model takes for the value: the word "email" in front of an address
const labelAsValue = (x) => /^(?:e-?mail|phone|telephone|mobile|cell|fax|web ?site|url|address|account|card|routing|number|ssn|password|user ?name)s?(?: (?:address|number|id))?$/i.test(x.text.trim());
const acronymAsName = (x) => typeOf(x.type) === 'PERSON' && (!/\p{L}/u.test(x.text) || NOT_NAME.has(x.text.trim()) || ROLE.test(x.text.trim()));
// an unsure find worth a person's look: capitalized words that are not all headings and roles (Agreement, The Agent), or
// one word in lower case that is no English word
const MONTHS = /\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\b/i;
const mayBeName = (type, t) => {
  if ((type !== 'PERSON' && type !== 'ORG') || t.length < 2 || !/^(?:\p{L}|\d{2,4} \p{Lu}\p{Ll}+(?! \d))/u.test(t) || MONTHS.test(t) || /[\n|{}[\]<>]/.test(t)) return false;
  const ws = t.split(/[^\p{L}\p{N}&'’.]+/u).filter(Boolean);
  if (ws.some((w) => w.length > 3 && !/^\p{Lu}/u.test(w))) return ws.length === 1 && !isOrdinaryWord(t.toLowerCase());
  return ws.some((w) => /^\p{Lu}/u.test(w)) && !ws.every((w) => isHeadingWord(w.toLowerCase()) || acronymAsName({ type: 'PERSON', text: w }));
};
const typeOf = (t) => String(t || 'PRIVATE').toUpperCase().replace(/[^A-Z_]/g, '') || 'PRIVATE';
const digitsOf = (s) => s.replace(/[^0-9]/g, '');

// legal forms at the end of a company name: "Teche Marine" and "Teche Marine LLC" are one company
const LEGAL_FORM = /(?:[,\s]+(?:inc|incorporated|llc|l\.l\.c|ltd|limited|corp|corporation|co|lp|llp|lllp|pllc|plc|gmbh|ag|sa|nv|bv)\.?)+$/i;

// A part of a name of two or more words that is not an ordinary word (thibodeaux of Maria Thibodeaux, cocodrie of
// Cocodrie Holdings) is that name in any case. A part that is one (will, hunter, holdings), or a one-word name (May,
// Grace), still needs its capital.
const wordCount = (v) => v.replace(LEGAL_FORM, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean).length;
// a value written as initials or an acronym with "&" (D.K, W. O, P&G): found again only in that shape, never as dk or pg
const ABBREV = /^\p{Lu}(?:[.&] ?\p{Lu})+\.?$/u;
const shapeOf = (v) => v.replace(/\s|\.$/g, '');
const anyCase = (part, value) => !isOrdinaryWord(part) && wordCount(value) >= 2;

function canonical(type, value) {
  if (type === 'ORG') return `w:${key(value.replace(/['’]s\b/gi, '').replace(LEGAL_FORM, ''))}`;
  if (type === 'SECRET') return `SECRET:${value.trim()}`; // case matters: two tokens that differ only in case are two secrets
  const host = /^(?:https?:\/\/)?(?:www\.)?([^\/\s]+?)\/?$/i.exec(value.trim())?.[1];
  if ((type === 'URL' || type === 'DOMAIN') && host) return `HOST:${host.toLowerCase()}`; // https://egret.example and egret.example
  if (type === 'EMAIL' || type === 'URL' || type === 'DOMAIN') return `${type}:${value.trim().toLowerCase()}`;
  if (NUMERIC.has(type)) return `#${key(value)}`; // the same number is one entity whatever it was taken for
  return `w:${key(value.replace(/['’]s\b/gi, ''))}`; // words: Teche Consulting, TECHE CONSULTING, teche-consulting and Teche Consulting's are one
}

/** Every canonical key a value may have, whatever it is taken for: how "Heartland Freight = KEEP" finds its entity. */
export const keepKeys = (v) => new Set(['ORG', 'PERSON', 'URL', 'EMAIL', 'DOMAIN', 'ACCOUNT', 'SECRET'].map((t) => canonical(t, v)));

/**
 * What to write in a word list ("... = KEEP") so that an entity (of result.entities) is left in: its fullest value that
 * stands for it by itself. Null when none does ("Maria", of a Maria Thibodeaux: another Maria would be left in too).
 */
export const keepWord = (e) => e.values.map((v) => v.replace(/['’]s$/, '').replace(/(?<=\w{2})\.$/, '').trim())
  .filter((v) => keepKeys(v).has(e.key)).sort((a, b) => b.length - a.length)[0] ?? null;

/** Overlapping or touching spans become one, named after the stronger type. */
function merge(spans) {
  const sorted = spans.filter((s) => s.end > s.start).sort((a, b) => a.start - b.start || b.end - a.end);
  const out = [];
  for (const s of sorted) {
    const cur = out[out.length - 1];
    if (cur && s.start < cur.end) {
      if (s.end > cur.end) cur.end = s.end;
      const ps = PRIORITY[s.type] ?? 5, pc = PRIORITY[cur.type] ?? 5;
      // same strength: what the user listed, then what an earlier document of the session found, wins over a rule
      // a name inside a company's own name is the company's (Johnson & Johnson Inc., Ernst & Young LLP)
      const inOrg = cur.source === 'org-suffix' && s.end <= cur.end && s.type === 'PERSON';
      // a name part found inside a longer value is that value's: "dave" in @U02DAVE_OKAFOR is not Dave Reinhardt
      const inside = s.source === 'alias' && cur.source !== 'alias' && s.end <= cur.end && s.end - s.start < cur.end - cur.start;
      if (!inOrg && !inside && (ps > pc || (ps === pc && (KNOWN[s.source] ?? 0) > (KNOWN[cur.source] ?? 0)))) Object.assign(cur, { type: s.type, category: s.category, source: s.source, entity: s.entity });
      cur.sources.add(s.source);
    } else out.push({ ...s, sources: new Set([s.source]) });
  }
  return out;
}

/**
 * Who owns each name part. A full name (one whose parts are not all inside a longer name) claims its parts; a part
 * claimed by one entity only is that entity's alias. A part two entities claim ("Teche" in Teche Consulting Group
 * and Teche Marine LLC; "Maria" with two Marias) belongs to neither: a lone mention of it is still hidden, as its
 * own placeholder, but never merged into one of them, so restore can't put the wrong name back.
 */
function partOwners(items) {
  const claims = new Map(); // part → Map(entity → longest span)
  const byPart = new Map(); // part → the items that have it, so the "inside a longer name" test looks only there
  // one entry per distinct list of parts: a document naming the same person thousands of times made this quadratic
  const lists = new Map();
  for (const it of items) { const k = it.parts.join('\u0000'); if (!lists.has(k)) lists.set(k, it.parts); }
  for (const parts of lists.values()) for (const p of new Set(parts)) { if (!byPart.has(p)) byPart.set(p, []); byPart.get(p).push(parts); }
  const subCache = new Map();
  for (const it of items) {
    const k = it.parts.join('\u0000');
    if (!subCache.has(k)) subCache.set(k, it.parts.length > 0 && (byPart.get(it.parts[0]) ?? []).some((o) => o.length > it.parts.length && it.parts.every((p) => o.includes(p))));
    const sub = subCache.get(k);
    if (sub || !it.parts.length) continue;
    for (const p of it.parts) {
      if (!claims.has(p)) claims.set(p, new Map());
      const m = claims.get(p);
      const cur = m.get(it.s.entity);
      if (!cur || it.s.end - it.s.start > cur.end - cur.start) m.set(it.s.entity, it.s);
    }
  }
  const owner = new Map();
  for (const [p, m] of claims) owner.set(p, m.size === 1 ? [...m.values()][0] : null);
  return owner;
}

/**
 * A shorter mention takes the entity of the full name it is part of: "Maria", "Maria's" and "Thibodeaux" are the
 * same [PERSON_1] as "Dr. Maria Thibodeaux", and "Teche" the same [ORG_1] as "Teche Consulting Group" when no
 * other entity has the word.
 */
function linkMentions(spans, text, st, plain) {
  linkNicknames(spans, text);
  linkAddresses(spans, text, st);
  const wordy = spans.filter((s) => WORDY.has(s.type)).map((s) => ({ s, parts: nameParts(text.slice(s.start, s.end)) }));
  const owner = partOwners(wordy);
  // an initial says which first name: "B. Bodén" is not "Gunnar Bodén" (his brother, say), "G. Bodén" may be
  const initialOf = (x) => /^(?:\p{Lu}\p{Ll}{1,3}\.?\s+)?(\p{Lu})\.\s*\p{Lu}/u.exec(text.slice(x.start, x.end))?.[1].toLowerCase();
  for (const { s, parts } of wordy) {
    // "Revenue Management" is not "Corporate Revenue Analytics" in a text about revenue
    if (s.type === 'ORG' && parts.every((p) => plain(p, [0, 1], 'ORG'))) continue;
    const owners = new Set(parts.map((p) => owner.get(p)));
    if (parts.length && owners.size === 1) {
      const o = [...owners][0];
      const i = o && o !== s && s.type === 'PERSON' && initialOf(s);
      if (i && nameParts(text.slice(o.start, o.end))[0]?.[0] !== i) continue;
      if (o && o !== s) Object.assign(s, { entity: o.entity, type: o.type });
    }
  }
}

/** The start of one address given in full, here or earlier in the session, is that address: 555 Eglinton Avenue. */
function linkAddresses(spans, text, st) {
  const full = new Map(); // a start of an address → its entity, null when two have it
  const wordsOf = (v) => v.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const add = (entity, v) => { const ws = wordsOf(v); if (/^\d/.test(ws[0] ?? '')) for (let n = 3; n < ws.length; n++) { const k = ws.slice(0, n).join(' '); full.set(k, full.has(k) && full.get(k) !== entity ? null : entity); } };
  const here = spans.filter((s) => s.type === 'ADDRESS');
  if (!here.length) return;
  for (const e of st.ents.values()) if (e.type === 'ADDRESS') for (const v of e.values.keys()) add(e.key, v);
  for (const s of here) add(s.entity, text.slice(s.start, s.end));
  for (const s of here) s.entity = (!st.ents.has(s.entity) && full.get(wordsOf(text.slice(s.start, s.end)).join(' '))) || s.entity;
}

let NICK = null;
const nicknamesOf = (first) => (NICK ??= new Map(NICKNAMES.split(' ').map((e) => e.split(':')).map(([f, n]) => [f, n.split(',')]))).get(first) ?? [];
// a first name's short forms: its nicknames (michael: mike, mick) and its first three or four letters (rajesh: raj, raje)
const shortForms = (f) => [...nicknamesOf(f), ...[3, 4].filter((k) => k < f.length - 1).map((k) => f.slice(0, k))];

/**
 * A nickname or short form takes the entity of the one person named in full whose first name it is short for:
 * "Mike Donnelly" and "Mike" are [PERSON_1] with "Michael Donnelly", "Raj" with "Rajesh Iyer". Fail closed: when two
 * people named in full could be meant (Michael Tran and Mike Reyes for "Mike"; Samantha Cole and Samuel Okafor for
 * "Sam"), or the word is itself part of someone's full name, it keeps its own placeholder. Runs before the parts of
 * names are shared out, so "Donnelly" then follows the person it now belongs to.
 */
function linkNicknames(spans, text) {
  const people = [];
  for (const s of spans) if (s.type === 'PERSON') { const parts = nameParts(text.slice(s.start, s.end)); if (parts.length) people.push({ s, parts }); }
  // a first name or a short form of one → the entities named in full it may stand for; the same with the surname,
  // so a text naming thousands of Johns looks each one up once
  const alone = new Map(), withLast = new Map();
  const claim = (m, k, e) => { if (!m.has(k)) m.set(k, new Set()); m.get(k).add(e); };
  const full = new Set(); // entities named in full
  const inFull = new Set(); // every part of a name given in full
  for (const { s, parts } of people) if (parts.length >= 2) {
    full.add(s.entity);
    for (const p of parts) inFull.add(p);
    for (const n of [parts[0], ...shortForms(parts[0])]) { claim(alone, n, s.entity); claim(withLast, `${n} ${parts.at(-1)}`, s.entity); }
  }
  const remap = new Map();
  for (const { s, parts } of people) {
    if (remap.has(s.entity) || parts.length > 2) continue;
    let may;
    // a short form alone: the one person it may stand for, unless it is a part of a full name (partOwners decides
    // those) or already some full name's
    if (parts.length === 1) may = inFull.has(parts[0]) || full.has(s.entity) ? null : alone.get(parts[0]);
    // a full name: the one other with the same surname whose first name this one's is short for
    else may = withLast.get(`${parts[0]} ${parts[1]}`);
    if (!may || may.size - (may.has(s.entity) ? 1 : 0) !== 1) continue;
    let to;
    for (const e of may) if (e !== s.entity) { to = e; break; }
    if (!remap.has(to)) remap.set(s.entity, to);
  }
  if (remap.size) for (const s of spans) if (remap.has(s.entity)) s.entity = remap.get(s.entity);
}

/**
 * What a long document writes for a name it has given in full: a person's initials (W.O. for W. Ostrowski, D.K. for
 * Deborah Klein), an organization's acronym (MGH for Massachusetts General Hospital, P&G for Procter & Gamble). Only
 * the written shapes count: dotted initials, an acronym in capitals of three or more letters or with "&".
 */
function abbreviationOf(type, v) {
  const ws = v.replace(LEGAL_FORM, '').split(/[\s/–—-]+/).filter((w) => /[\p{L}&]/u.test(w) && !/^(?:mr|mrs|ms|mx|dr|prof|sir)\.?$/i.test(w));
  if (type === 'PERSON') {
    if (ws.length < 2 || ws.length > 4 || ws.includes('&') || !ws.every((w) => /^\p{Lu}/u.test(w))) return null;
    return ws.map((w) => w[0]).join('.');
  }
  if (type !== 'ORG') return null;
  const amp = ws.length === 3 && ws[1] === '&';
  const sig = ws.filter((w) => !/^(?:&|and|of|the|for|de|du|la|y)$/i.test(w));
  if (sig.length > 6 || !sig.every((w) => /^\p{Lu}/u.test(w))) return null;
  if (amp) return `${ws[0][0]}&${ws[2][0]}`;
  return sig.length >= 3 ? sig.map((w) => w[0]).join('') : null;
}

/** Words a found value brings with it: a person's or organization's name parts, an email's name, a domain's name. */
// A word of a longer name that the text itself also uses as a plain word does not stand for the name: after "Customer
// Success Team", in a text about "the customer", the Customer of a heading is not that team. It still does next to
// another word of the name (Customer Success). A person's own names always count: Grace Okonkwo is Grace, grace
// period or not.
const plainWords = (text) => {
  const lower = new Set(text.match(/(?<![\p{L}\p{N}@._/-])\p{Ll}[\p{Ll}'’]{2,}(?![.-]?[\p{L}\p{N}@_/])/gu)); // not the cam of cam.dubois@
  return (p, parts, type) => parts.length > 1 && (lower.has(p) || lower.has(`${p}s`)) && isOrdinaryWord(p) && !(type === 'PERSON' && isNamePart(p));
};

// Rights, after Customer: one ordinary word that is nobody's name
const plainAlone = (v) => { const w = v.trim().replace(/[.,;:]$/, '').toLowerCase(); return /^\p{L}+$/u.test(w) && isOrdinaryWord(w) && !isNamePart(w); };

function aliasesOf(spans, text, plain) {
  const list = [];
  const abbr = new Map(); // an abbreviation or a nickname → { item, entities }: one two names share belongs to neither
  for (const s of spans) {
    if (s.type !== 'PERSON' && s.type !== 'ORG') continue;
    const a = abbreviationOf(s.type, text.slice(s.start, s.end));
    if (!a) continue;
    const k = `${s.type}:${a}`;
    if (!abbr.has(k)) abbr.set(k, { item: { word: a, shape: true, type: s.type, source: 'alias', category: s.category }, entities: new Set() });
    abbr.get(k).entities.add(s.entity);
  }
  // a model's number (an account, a phone) brings no parts: INV-2026-0418 is not found again as every 2026
  const parted = (s) => WORDY.has(s.type) || (s.source === 'model' && !NUMERIC.has(s.type));
  const owner = partOwners(spans.filter(parted).map((s) => ({ s, parts: nameParts(text.slice(s.start, s.end)) })));
  for (const s of spans) {
    const v = text.slice(s.start, s.end);
    if (parted(s)) {
      // a part two entities share is still found everywhere, but as its own entity. A person the text names in lower
      // case ("mike donnelly") is found in lower case too ("ask mike").
      const caps = s.type !== 'PRIVATE' && !(s.source === 'first-name' && /^\p{Ll}/u.test(v));
      const parts = nameParts(v);
      for (const p of parts) list.push({ word: p, plain: plain(p, parts, s.type), type: s.type, entity: owner.get(p) === null ? `w:${key(p)}` : s.entity, source: 'alias', category: s.category, capsOnly: caps && !anyCase(p, v) });
      // an acronym in parentheses right after: Teche Consulting Group (TCG)
      const ac = text.slice(s.end, s.end + 12).match(/^\s*\(([A-Z]{2,6})\)/);
      // ...but not a person's job title: Marguerite Thibodeaux (CFO), Gregory Tan (SVP)
      if (ac && !(s.type === 'PERSON' && ROLE.test(ac[1]))) list.push({ word: ac[1], type: s.type, entity: s.entity, source: 'alias', category: s.category, capsOnly: true, exact: true });
      // the short name a table cell or a bracket gives right after a full name: Rajesh Iyer | Raj |, Wells Hartman
      // (Welly). In a cell it must be a short form of the first name; in brackets it must start like it.
      const first = s.type === 'PERSON' && wordCount(v) >= 2 ? nameParts(v)[0] : null;
      const nm = first && text.slice(s.end, s.end + 20).match(/^[ \t]*(?:\|[ \t]*|([("“]))(\p{Lu}\p{Ll}{1,11})(?=[ \t]*(?:\||[)"”]))/u);
      if (nm && (shortForms(first).includes(nm[2].toLowerCase()) || (nm[1] && nm[2].slice(0, 2).toLowerCase() === first.slice(0, 2)))) {
        const k = `nick:${nm[2].toLowerCase()}`;
        if (!abbr.has(k)) abbr.set(k, { item: { word: nm[2], type: s.type, source: 'alias', category: s.category, capsOnly: true }, entities: new Set() });
        abbr.get(k).entities.add(s.entity);
      }
    }
    if (s.type === 'EMAIL' || s.type === 'URL' || s.type === 'DOMAIN') {
      const host = (s.type === 'EMAIL' ? v.split(/@|\s+at\s+|\[at\]|\(at\)/i).pop() : v.replace(/^[a-z]+:\/\/|^www\./i, '').split(/[/?#:]/)[0]).toLowerCase();
      const labels = host.split(/\s*(?:\.|\[dot\]|\(dot\)|\s+dot\s+)\s*/).filter(Boolean);
      const name = labels.length >= 2 ? labels[labels.length - 2] : '';
      if (name.length >= 4 && !MAIL_HOSTS.has(name)) list.push({ word: name, type: 'ORG', entity: `w:${key(name)}`, source: 'alias', category: 'orgs', capsOnly: false });
      if (s.type === 'EMAIL') {
        for (const w of v.split('@')[0].toLowerCase().split(/[^a-z]+/)) {
          if (w.length >= 3 && isNamePart(w)) list.push({ word: w, type: 'PERSON', entity: `w:${w}`, source: 'alias', category: 'names', capsOnly: true });
        }
      }
    }
  }
  for (const { item, entities } of abbr.values()) list.push({ ...item, entity: entities.size === 1 ? [...entities][0] : `w:${key(item.word)}` });
  return list;
}

/** Spans for a list of { word, type, entity, capsOnly }: capsOnly ones count only where the text writes them capitalized. */
const findWords = (f, list, opts) => words(list, opts).find(f);
/** The same, less the plain words of a name that stand alone: no other word of it, or of another name, right before or after. */
function findAliases(f, list, spans) {
  // word → its entities, not one joined key: an entity can be a whole long value (see words() above)
  const alone = new Map();
  for (const x of list) if (x.plain) { if (!alone.has(x.word)) alone.set(x.word, new Set()); alone.get(x.word).add(x.entity); }
  for (const x of list) if (!x.plain) alone.get(x.word)?.delete(x.entity); // the whole of another form of the name
  const hits = findWords(f, list).sort((a, b) => a.start - b.start);
  const names = spans.filter((s) => s.type === 'ORG' || s.type === 'PERSON');
  const starts = new Set(names.map((s) => s.start)), ends = new Set(names.map((s) => s.end));
  const beside = (h) => ends.has(h.start - 1) && f.text[h.start - 1] === ' ' || starts.has(h.end + 1) && f.text[h.end] === ' ';
  const near = (a, b) => a && b && a.entity === b.entity && a.word !== b.word && /^[ \t]*(?:[&,–-]|and)?[ \t]*$/.test(f.text.slice(a.end, b.start));
  return hits.filter((h, i) => !alone.get(h.word)?.has(h.entity) || near(hits[i - 1], h) || near(h, hits[i + 1]) || beside(h));
}
// the same as a matcher that can grow: add(more) puts more words in, find(f) finds every word added so far
function words(list, opts) {
  const m = termMatcher([], fold, opts);
  // word → entity → its item (a find per hit was quadratic on long documents). Nested, not one joined key: an entity
  // can be a whole long value, and a joined key copies and hashes it again for every hit.
  const items = new Map();
  const add = (more) => {
    m.add(more);
    for (const x of more) { let e = items.get(x.word); if (!e) items.set(x.word, (e = new Map())); if (!e.has(x.entity)) e.set(x.entity, x); }
  };
  add(list);
  return { add, has: m.has, find: (f, skip) => m(f, span).filter((h) => { const x = items.get(h.word)?.get(h.entity); return !(x?.part && skip?.(h)) && wordHit(f, h, x); }) };
}
const wordHit = (f, h, item) => {
  const raw = f.text.slice(h.start, h.end);
  if (item?.exact) return raw === item.word;
  // initials and acronyms count only as written: D.K. or D. K. (not DK or dk), MGH, P&G
  if (item?.shape) return shapeOf(raw) === item.word && !(/^[AP]\.M$/.test(item.word) && /\d\s*$/.test(f.text.slice(Math.max(0, h.start - 3), h.start))); // not 10 A.M.
  if ((item?.type === 'PERSON' || item?.source === 'alias') && beforePlace(f.text, h.end)) return false;
  return !item?.capsOnly || /^(?:\p{N}.*)?\p{Lu}/su.test(raw); // 3M and 23andMe start with a digit
};

// A session's entities and what is found with them (its names, the parts of its names, the leak gate's words and
// numbers), kept on the session object a scrub returns. The next scrub of that session grows them by what it finds,
// so a scrub costs its own text, not the whole session again; any older session's are built again from its list.
const STATE = Symbol('session state'), SEQ = Symbol('session seq');
function stateOf(session) {
  const old = session?.[STATE];
  if (old && session[SEQ] === old.seq) return old;
  const st = { seq: 0, ents: new Map(), byId: new Map(), counter: {}, names: termMatcher([], fold), parts: new Map(),
    partWords: termMatcher([], fold), multi: new Set(), gate: null };
  for (const e of session?.entities ?? []) { const x = st.ents.get(e.key) ?? entity(st, e.key, e.type, e.id); for (const v of e.values) value(st, x, v); for (const p of e.plain ?? []) x.plain.add(p); }
  mark(session, st);
  return st;
}
const mark = (session, st) => {
  if (!session || typeof session !== 'object' || !Object.isExtensible(session)) return;
  Object.defineProperty(session, STATE, { value: st, writable: true, configurable: true });
  Object.defineProperty(session, SEQ, { value: st.seq, writable: true, configurable: true });
};
function entity(st, key, type, id) {
  const e = { id, type, key, values: new Map(), plain: new Set(), seq: ++st.seq }; // values: value → when it was added; plain: its words that do not stand for it
  st.ents.set(key, e); st.byId.set(id, e);
  const n = /_(\d+)$/.exec(id);
  if (n) st.counter[type] = Math.max(st.counter[type] ?? 0, +n[1]);
  st.gate?.ids.add(id);
  return e;
}
function value(st, e, v) {
  if (e.values.has(v)) return;
  e.values.set(v, ++st.seq);
  if (WORDY.has(e.type)) {
    if (v.trim().length >= 2 && !ABBREV.test(v)) st.names.add([{ word: v, type: e.type, entity: e.key, source: 'session', category: 'session' }]);
    if (wordCount(v) >= 2) st.multi.add(e);
    // a part is the entity's while no other entity has it
    for (const p of nameParts(v)) {
      if (!st.parts.has(p)) { st.parts.set(p, e); st.partWords.add([{ word: p, entity: p }]); } else if (st.parts.get(p) !== e) st.parts.set(p, null);
    }
  }
  if (st.gate) gateAdd(st.gate, e, v);
}
// the parts of a session's earlier names ("Maria", "Thibodeaux"), each only if one earlier entity has it
function sessionParts(f, st, plain) {
  const out = [];
  for (const h of st.partWords(f, span)) {
    const e = st.parts.get(h.word);
    if (!e || e.plain.has(h.word) || plain(h.word, st.multi.has(e) ? [0, 1] : [0], e.type)) continue;
    const item = { word: h.word, type: e.type, capsOnly: e.type !== 'PRIVATE' && e.type !== 'HANDLE' && !(st.multi.has(e) && !isOrdinaryWord(h.word)) };
    if (wordHit(f, h, item)) out.push({ ...h, type: e.type, entity: e.key, source: 'session' });
  }
  return out;
}
// what the leak gate looks for: every value but those kept, its name parts and forms, and its digits
function gateOf(st, keep) {
  const kept = JSON.stringify([...keep]);
  if (st.gate?.kept === kept) return st.gate;
  const g = st.gate = { kept, keep: new Set(keep), words: words([], { anySep: true }), byDigits: new Map(), lengths: [], ids: new Set() };
  for (const e of st.ents.values()) { g.ids.add(e.id); for (const v of e.values.keys()) gateAdd(g, e, v); }
  return g;
}
function gateAdd(g, e, v) {
  if (g.keep.has(e.key)) return; // left in from now on, whatever an earlier text of the session hid
  if (!g.keep.has(v) && ABBREV.test(v)) g.words.add([{ word: shapeOf(v), type: e.type, entity: e.key, shape: true }]);
  else if (!g.keep.has(v)) {
    // a word only counts where it is written capitalized, unless the user listed it or it is a username. A value of
    // two or more words counts in any case and with any separator (maria-thibodeaux.docx, cocodrie_holdings), as do
    // its forms: without its legal form, and first and last name either way round. One word still needs its
    // capital: it may be a common word.
    const parts = WORDY.has(e.type) ? nameParts(v) : [];
    const bare = v.replace(LEGAL_FORM, '');
    const multi = bare.split(/[^\p{L}\p{N}]+/u).filter(Boolean).length >= 2;
    const needles = [{ word: v, type: e.type, entity: e.key, capsOnly: WORDY.has(e.type) && e.type !== 'PRIVATE' && e.type !== 'HANDLE' && !multi }];
    for (const p of parts) needles.push({ word: p, part: true, type: e.type, entity: e.key, capsOnly: e.type !== 'PRIVATE' && !(multi && !isOrdinaryWord(p)) });
    if (multi && WORDY.has(e.type)) {
      const forms = parts.length >= 2 ? [bare, parts.join(' '), `${parts[0]} ${parts.at(-1)}`, `${parts.at(-1)} ${parts[0]}`] : [bare];
      for (const w of forms) needles.push({ word: w, type: e.type, entity: e.key, capsOnly: false });
    }
    g.words.add(needles);
  }
  if (!NUMERIC.has(e.type) && e.type !== 'DOB' && e.type !== 'ADDRESS') return;
  const d = digitsOf(v);
  if (d.length < 6) return;
  g.byDigits.set(d, e);
  if (!g.lengths.includes(d.length)) g.lengths = [...g.lengths, d.length].sort((a, b) => a - b);
}
const snapshot = (st, at) => {
  const list = [];
  for (const e of st.ents.values()) if (e.seq <= at) {
    const values = [];
    for (const [v, s] of e.values) if (s <= at) values.push(v);
    list.push({ id: e.id, type: e.type, key: e.key, values, ...(e.plain.size ? { plain: [...e.plain] } : {}) });
  }
  return list;
};

/**
 * Scrub a text. Options:
 *   categories: { names: true, dates: false, ... } over CATEGORIES' defaults
 *   terms: the user's own words, as text (one a line, "= TYPE" optional) or [{ word, type }]. The type KEEP leaves a
 *     word in, wherever it is found, unless another of the words hides it
 *   found: more values to replace, [{ text, type }] (a local model's findings, llm.js); one marked `maybe` is not
 *     replaced, only listed in `residual` when it is still in the result
 *   keep: canonical keys or exact values the user chose to leave in
 *   session: the `session` a previous scrub returned, so placeholders stay the same across a session's documents
 *   ids: a Map the caller keeps and passes again each time it scrubs with other settings (key → placeholder id, filled
 *     here), so a placeholder that was handed out never comes to stand for another value. Unlike a session it hides
 *     nothing by itself, so a value left in, or a word taken off the list, stays in the text
 *   spansOnly: only find the values; returns { spans } and leaves the session as it was
 *   strict: also hide every word that may be a name and is not an ordinary English word (names.js detectStrict):
 *     close to every name, at the cost of hiding more words that are not names
 * Returns { text, spans, edits, entities, key, gate, residual, left, counts, session }; edits are the places replaced,
 * the leak gate's too, as { start, end, id } in the text given.
 */
// Encoded text a model can read back: HTML entities, percent-encoding, \u escapes and base64. Each run is decoded and
// checked like any text; if the decoded form holds a value, the whole encoded run is replaced.
const utf8Text = (bytes) => { const t = new TextDecoder('utf-8', { fatal: true }).decode(bytes); return /^[\p{L}\p{N}\p{P}\p{S}\p{Zs}\n\r\t]{6,}$/u.test(t) ? t : ''; };
// Text in base64. Line breaks are dropped first (MIME and PEM wrap it), and it is read from each of the four alignments
// (a word glued in front shifts it), in windows of 64 KB that overlap by half, so a long blob costs linear time and a
// value shorter than 32 KB sits whole in one window. A window that is text throughout counts; otherwise each long
// stretch of text in it does, so a few bytes that are not text around a value do not hide it.
const TEXT_RUN = /(?:(?!\uFFFD)[\p{L}\p{N}\p{P}\p{S}\p{Zs}\n\r\t]){16,}/gu;
function base64Text(s) {
  const c = s.replace(/[\s=]+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  const out = [];
  for (let w = 0; w < c.length; w += 32768) {
    const runs = [];
    for (let o = 0; o < 4; o++) {
      let p = c.slice(w + o, w + 65536);
      p = p.slice(0, p.length - (p.length % 4 === 1 ? 1 : 0));
      const bytes = Uint8Array.from(atob(p.padEnd(Math.ceil(p.length / 4) * 4, '=')), (ch) => ch.charCodeAt(0));
      let t = '';
      try { t = utf8Text(bytes); } catch { /* not UTF-8 throughout */ }
      if (t) { runs.length = 0; runs.push(t); break; }
      runs.push(...(new TextDecoder().decode(bytes).match(TEXT_RUN) ?? []));
    }
    out.push(...runs);
    if (w + 65536 >= c.length) break;
  }
  return out.join('\n');
}
const ENCODED = [
  // HTML entities, %XX and \\u escapes are read by fold() one by one; base64, hex and base32 need decoding as a whole.
  // Only a decode that is text counts: a commit hash or a key is bytes, and stays.
  [/(?<![0-9a-fA-F])(?:[0-9a-fA-F]{2}){8,32768}(?![0-9a-fA-F])/g, (s) => utf8Text(Uint8Array.from(s.match(/../g), (h) => parseInt(h, 16)))],
  [/(?<![A-Za-z2-7])[A-Z2-7]{16,65536}={0,6}(?![A-Za-z0-9=])/g, (s) => {
    const bits = [...s.replace(/=+$/, '')].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
    return utf8Text(Uint8Array.from(bits.slice(0, bits.length - (bits.length % 8)).match(/.{8}/g), (b) => parseInt(b, 2)));
  }],
  [/(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/_-]{12,}={0,2}(?![A-Za-z0-9+/=_-])/g, base64Text],
  // base64 wrapped over lines: no line alone holds the value. Every line after the first is a whole line of it.
  [/(?<![A-Za-z0-9+/=_-])[A-Za-z0-9+/_-]{4,}={0,2}(?:[ \t]*\r?\n[ \t]*[A-Za-z0-9+/_-]{2,}={0,2}(?=[ \t]*(?:\r?\n|$)))+/g, base64Text],
];
// An encoding inside an encoding (hex of base64, base64 of base64) is read one layer per scrub of the decoded text, up
// to DEPTH layers and DEPTH times the text's length in decoded text all told, so the cost stays linear. A run past
// either bound that still decodes to text is not read but hidden: a value may be inside it.
const DEPTH = 4;
function encodedSpans(text, opts) {
  const out = [];
  const depth = opts.decoded ?? 0;
  const work = opts.work ?? { left: DEPTH * text.length + 4096 };
  for (const [re, decode] of ENCODED) {
    for (const m of text.matchAll(re)) {
      let plain;
      try { plain = decode(m[0]); } catch { continue; }
      if (!plain || plain === m[0]) continue;
      work.left -= plain.length;
      const inner = depth < DEPTH && work.left >= 0 ? scrub(plain, { ...opts, session: undefined, decoded: depth + 1, work }) : null;
      if (inner && !inner.spans.length) continue;
      const top = inner ? inner.spans.reduce((a, b) => ((PRIORITY[b.type] ?? 0) > (PRIORITY[a.type] ?? 0) ? b : a)) : { type: 'SECRET' };
      out.push({ start: m.index, end: m.index + m[0].length, type: top.type, category: top.category ?? 'secrets', source: 'encoded' });
    }
  }
  return out;
}

export function scrub(text, opts = {}) {
  const on = Object.fromEntries(Object.entries(CATEGORIES).map(([k, v]) => [k, opts.categories?.[k] ?? v.on]));
  const keep = new Set(opts.keep ?? []);
  const st = stateOf(opts.session);
  const listed = Array.isArray(opts.terms) ? opts.terms : parseTermList(opts.terms);
  const terms = listed.filter((t) => t.type !== 'KEEP');
  const f = deepFold(text, { markup: true });

  // numbers written with letters drawn like digits (ЗЗ7-555-0142, l23-45-6789): the number rules run again on a copy
  // where those letters read as digits; only number-shaped findings are taken from it
  const fd = digitFold(f);
  let spans = [
    ...detectPatterns(f, on, span).filter((s) => !(s.type === 'PERSON' && plainAlone(text.slice(s.start, s.end)))),
    ...(fd.folded === f.folded ? [] : detectPatterns(fd, on, span).filter((s) => NUMERIC.has(s.type) || s.type === 'SECRET')),
    ...detectNames(f, on, span),
    ...detectHandles(f, on, span),
    ...(opts.strict ? detectStrict(f, on, span) : []),
    ...detectStructured(f, on, span),
    ...termMatcher(terms.map((t) => ({ ...t, type: typeOf(t.type), source: 'term', category: 'terms' })), fold)(f, span),
    ...(on.names ? termMatcher(transcriptSpeakers(text).map((word) => ({ word, type: 'PERSON', source: 'speaker', category: 'names' })), fold)(f, span) : []),
    // a session's earlier documents: the same person or company keeps the same placeholder in every file
    ...st.names(f, span),
    ...termMatcher((opts.found ?? []).filter((x) => x?.text && !x.maybe && x.text.trim().length >= 2 && !acronymAsName(x) && !labelAsValue(x) && !isRole(x.text))
      .map((x) => ({ word: x.text.trim(), type: typeOf(x.type), source: 'model', category: 'model', anySep: /[^\p{L}\p{N}\s._'’&/-]/u.test(x.text.trim()) })), fold)(f, span), // anySep: "905 Smith Key, New Olivia" has a comma
    ...encodedSpans(text, opts),
    // escapes nested deeper than deepFold reads: not read, hidden
    ...f.deeper.map(([start, end]) => ({ start, end, type: 'SECRET', category: 'secrets', source: 'encoded' })),
  ];
  for (const s of spans) s.entity ??= canonical(s.type, s.name ?? text.slice(s.start, s.end)); // a nickname's `name` is the full name

  const plain = plainWords(text);
  spans = spans.concat(sessionParts(f, st, plain));

  // aliases: the parts of every name, the name in every email address and domain, acronyms
  const aliases = aliasesOf(spans, text, plain);
  spans = spans.concat(findAliases(f, aliases, spans)); // concat, not push(...): a big document has more spans than a call takes arguments

  // initials right before a person's name are part of it: A. D. Goldberg, J. Okafor. Not after a capitalized word:
  // "Plan B. Smith", "Appendix C. Okafor"
  for (const s of spans) {
    if (s.type !== 'PERSON') continue;
    const before = text.slice(Math.max(0, s.start - 40), s.start);
    const m = /(?<![\p{L}\p{N}.])(?:\p{Lu}\.[ \t]?){1,3}$/u.exec(before);
    if (m && !/\p{Lu}[\p{L}'’-]*[ \t]+$/u.test(before.slice(0, m.index))) s.start -= m[0].length;
  }
  for (const s of widen(spans, text)) if (s.code && WORDY.has(s.type)) { s.type = 'ID'; s.entity = canonical('ID', text.slice(s.start, s.end)); }
  spans = merge(spans);
  linkMentions(spans, text, st, plain);
  // the list's KEEP words, but for a value that another word of the list hides
  if (terms.length < listed.length) {
    const hide = new Set([...terms.flatMap((t) => [...keepKeys(t.word)]), ...spans.filter((s) => s.sources.has('term')).map((s) => s.entity)]);
    for (const t of listed) if (t.type === 'KEEP') for (const k of keepKeys(t.word)) if (!hide.has(k)) keep.add(k);
  }
  const left = new Set();
  spans = spans.filter((s) => { const t = text.slice(s.start, s.end), stays = keep.has(s.entity) || keep.has(t); if (stays) left.add(t); return !stays; });

  // spans only (a check that reads where values are and keeps nothing): the session is left as it was
  if (opts.spansOnly) {
    return { spans: spans.map(({ start, end, type, entity: k, sources, category }) => ({ start, end, type, id: st.ents.get(k)?.id ?? k,
      text: text.slice(start, end), category, sources: [...sources] })) };
  }

  for (const id of opts.ids?.values() ?? []) { const [, type, n] = /^(.+)_(\d+)$/.exec(id); st.counter[type] = Math.max(st.counter[type] ?? 0, +n); }
  const idFor = (s) => {
    const e = st.ents.get(s.entity) ?? entity(st, s.entity, s.type, opts.ids?.get(s.entity) ?? `${s.type}_${(st.counter[s.type] ?? 0) + 1}`);
    opts.ids?.set(s.entity, e.id);
    const v = text.slice(s.start, s.end);
    value(st, e, v);
    if (WORDY.has(e.type)) { const parts = nameParts(v); for (const p of parts) if (plain(p, parts, e.type)) e.plain.add(p); }
    return e.id;
  };
  let out = '';
  let at = 0;
  for (const s of spans) {
    s.id = idFor(s);
    s.text = text.slice(s.start, s.end);
    out += text.slice(at, s.start) + `[${s.id}]`;
    at = s.end;
  }
  out += text.slice(at);

  // where the text given was replaced, by its own offsets: applied to it, they give the result
  let edits = spans.map(({ start, end, id }) => ({ start, end, id }));

  // the leak gate: look for every value again in the output, through the same folding, and replace what survived
  const gate = [];
  const g = gateOf(st, keep);
  for (let round = 0; round < 3; round++) {
    const fixed = leakPass(out, st, g, aliases);
    if (!fixed.hits.length) break;
    for (const h of fixed.hits) gate.push(h);
    edits = withGate(edits, fixed.at);
    out = fixed.text;
  }

  // what still looks identifying in the result, for the person to look at (it may be something they chose to keep)
  const kept = (type, t) => keep.has(t) || keep.has(canonical(typeOf(type), t));
  const blank = out.replace(PLACEHOLDER, (m) => ' '.repeat(m.length));
  const fb = fold(blank, { markup: true });
  const residual = merge([...detectPatterns(fb, on, span), ...detectNames(fb, on, span)])
    .map((s) => ({ type: s.type, text: blank.slice(s.start, s.end) }))
    .filter((r) => r.text.trim() && !kept(r.type, r.text));
  // and what a model took for a name without being sure
  const named = new Set(residual.map((r) => r.text.toLowerCase()));
  for (const x of opts.found ?? []) {
    if (!x?.maybe) continue;
    // whole, or the part of it that is still there ("737 Supply Chain, [ORG_1]")
    for (const t of blank.includes(x.text.trim()) ? [x.text.trim()] : x.text.split(/\s*[,;:()\u2013\u2014]\s*/)) {
      if (!mayBeName(x.type, t) || named.has(t.toLowerCase()) || kept(x.type, t) || !blank.includes(t)) continue;
      named.add(t.toLowerCase());
      residual.push({ type: typeOf(x.type), text: t });
    }
  }

  const counts = {};
  for (const id of new Set(spans.map((s) => s.id))) { const t = st.byId.get(id).type; counts[t] = (counts[t] ?? 0) + 1; }
  // the entities, the key and the session as of this scrub, built when read: a caller that scrubs many texts of one
  // session reads them once, at the end
  const seq = st.seq;
  let list, map;
  const now = () => (list ??= snapshot(st, seq));
  const session = { get entities() { return now(); } };
  mark(session, st);
  return {
    text: out,
    spans: spans.map(({ start, end, type, id, text: t, sources, category }) => ({ start, end, type, id, text: t, category, sources: [...sources] })),
    edits,
    get entities() { return now(); },
    // each placeholder restores to its fullest form: "Maria Thibodeaux", not "Maria's" or "Maria"; a sentence's
    // full stop stays with the sentence ("Egret Energy LLC." restores as "Egret Energy LLC")
    get key() {
      return (map ??= { version: 1, map: Object.fromEntries(now().map((e) => [e.id, e.values.map((v) => v.replace(/['’]s$/, '').replace(/(?<=\w{2})\.$/, '')).sort((a, b) => b.length - a.length)[0]])) });
    },
    gate,
    residual,
    left: [...left], // values found and left in because `keep` or a KEEP word says so
    counts,
    // pass this back as opts.session for the next document of the same session
    session,
  };
}

/**
 * What of a scrub's entities (result.entities) is still in a text, found as the leak gate finds it: folded, so another
 * case, width, look-alike letter, invisible mark or separator (TechePartners, TECHE PARTNERS) still counts.
 */
export const leaksIn = (text, entities) => {
  const st = stateOf({ entities: entities.map((e, i) => ({ ...e, key: i })) });
  return leakPass(text, st, gateOf(st, new Set()), []).hits;
};

/** One pass of the leak gate: every entity's values, name parts and numbers looked for in the text. */
function leakPass(out, st, g, aliases) {
  const f = deepFold(out, { markup: true });
  let hits = g.words.find(f, (h) => st.ents.get(h.entity)?.plain.has(h.word));
  // an alias whose word is already a value's is that value's, as one list of words would have it
  const more = aliases.filter((a) => !a.plain && !g.keep.has(a.entity) && st.ents.has(a.entity) && !g.words.has(a.word));
  if (more.length) hits = hits.concat(findWords(f, more, { anySep: true }));
  // numbers: the same digits with any spacing or punctuation between them. One scan of the text's digit runs, then
  // a substring search per value in each run, so the work stays linear in the text (a regex per value was not).
  // looked up by digits at each position and length: a scan per value was quadratic on long documents
  const { byDigits, lengths: numLengths } = g;
  if (byDigits.size) {
    const fd = digitFold(f); // its own maps: a look-alike outside the BMP is two units read as one digit
    // a run is digits with anything but letters between them: 4,471,920,385, 123;45;6789, [337] 555 0142
    for (const m of fd.folded.matchAll(/\d(?:[^\p{L}\p{N}]*\d)*/gu)) {
      const at = []; // folded offset of each digit in the run
      for (let i = 0; i < m[0].length; i++) if (m[0][i] >= '0' && m[0][i] <= '9') at.push(m.index + i);
      const run = m[0].replace(/\D/g, '');
      // a value may start or end inside a run only where a separator sits (the digits must stand on their own)
      const edge = (k) => k === 0 || k === at.length || at[k] - at[k - 1] > 1;
      for (let k = 0; k < run.length; k++) {
        if (!edge(k)) continue;
        for (const n of numLengths) {
          if (k + n > run.length) break;
          const e = byDigits.get(run.slice(k, k + n));
          if (!e || !edge(k + n)) continue;
          const [start, end] = span(fd, at[k], at[k + n - 1] + 1);
          hits.push({ start, end, type: e.type, entity: e.key });
        }
      }
    }
  }
  // never inside a placeholder this scrub wrote. Text of the same shape the input brought ([X_4471920385]) is text
  const ids = g.ids;
  const holes = [...out.matchAll(PLACEHOLDER)].filter((m) => ids.has(`${m[1]}_${m[2]}`)).map((m) => [m.index, m.index + m[0].length]);
  hits = hits.filter((h) => !holes.some(([a, b]) => h.start < b && h.end > a));
  if (!hits.length) return { text: out, hits: [], at: [] };
  const merged = merge(hits.map((h) => ({ ...h, source: 'gate' })));
  const put = merged.map((h) => ({ start: h.start, end: h.end, id: st.ents.get(h.entity)?.id ?? 'PRIVATE_0' }));
  let text = '';
  let at = 0;
  for (const h of put) {
    text += out.slice(at, h.start) + `[${h.id}]`;
    at = h.end;
  }
  return { text: text + out.slice(at), hits: merged.map((h) => ({ type: h.type, text: out.slice(h.start, h.end) })), at: put };
}

/** The leak gate's finds (offsets in the result so far) put among the edits (offsets in the text given). */
function withGate(edits, finds) {
  const all = [];
  let k = 0, longer = 0; // by how much the result is longer than the text, up to here
  for (const h of finds) {
    for (; k < edits.length && edits[k].start + longer <= h.start; k++) { all.push(edits[k]); longer += edits[k].id.length + 2 - (edits[k].end - edits[k].start); }
    all.push({ start: h.start - longer, end: h.end - longer, id: h.id });
  }
  return all.concat(edits.slice(k));
}

/**
 * Put the real values back. Placeholders are found as written ([PERSON_1]) and as a model may rewrite them
 * (PERSON_1, Person_1, [person 1], PERSON-1); only ids in the key are replaced.
 */
// Where a restored value would leave the reader's screen: a link or image address (Markdown or HTML), a bare URL.
// A model that writes ![x](https://site/p?n=[PERSON_1]) would have the reader's app fetch the real name; there the
// placeholder stays as written. The link's visible text is still restored.
const LINK_ZONES = [
  // Markdown [text](address) and ![alt](address): everything from "](" to the closing ")", so spaces, a title, an
  // <address with spaces>, escaped or nested parentheses all count; still open at the end of what has streamed so
  // far, it runs to the end. A blank line ends it, as it ends a paragraph. Over-matching only leaves a placeholder.
  /\]\((?:\\.|[^()\n\\]|\n(?![ \t]*\n)|\((?:\\.|[^()\n\\])*\))*\)?/g,
  // Markdown reference definitions: the rest of the line, or the next one. One inside a list item or a block quote
  // counts for the whole document too, and a label ends at a bracket that is not escaped (it holds no unescaped "[",
  // so a line that opens one and never closes it stops at the next "[")
  /^(?:[ \t]*(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t])))*[ \t]*\[(?:\\.|[^[\]\\]){1,999}\]:[ \t]*\n?.*/gm,
  /<(?:https?|ftp|mailto|data):[^>\s]*>/gi, // autolinks
  // a whole HTML tag, every attribute in it (src, srcset, style with url() or image-set(), onerror, ...), and a tag
  // still open at the end of what has streamed so far: no list of attributes to keep up to date
  /<[A-Za-z!\/?][^>]*>?/g,
  /<(style|script|svg|math|template)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, // their whole content too
  /\b(?:src|href|action|formaction|srcset|poster|background|data|ping|xlink:href|content)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, // HTML attributes
  /\b(?:url|image-set|-webkit-image-set|image|cross-fade|element|src)\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\)?/gi, // CSS url(...), image-set(...)
  /@import\s+[^;\n]*/gi, // CSS @import
  // bare addresses, with a scheme or www.: an autolinker links them after "_" too, and no word boundary is asked for
  // (xhttps://... keeps its placeholder; that only leaves it unrestored)
  /(?:(?:https?|ftp|wss?|data|javascript):|www\.)[^\s<>"'`]+/gi,
];

// what ends a token in the text as written: no address, link, attribute or tag runs past one
const ZONE_BREAK = /[\t\n\v\f\r <>'"`]/;

/** The link and address zones of text, as [start, end) offsets into text (`before` is the raw text preceding it). */
export function linkZones(text, before = '') {
  const whole = before + text;
  // found in the folded text, so an escaped scheme (&#104;ttp:) or a look-alike letter still opens a zone
  const f = fold(whole);
  const zones = [...LINK_ZONES.flatMap((re) => [...f.folded.matchAll(re)].map((m) => [m.index, m.index + m[0].length])), ...markdownTargets(f.folded), ...bareHosts(f.folded)];
  // An escape that folds to a space, a line break, a quote or a ")" (&#10; %20 &nbsp; &#41;) ends a match in the fold
  // where the text as written goes on: the reader's renderer keeps one address there. So a zone that ends at or just
  // after such a character runs on to the end of that token as written. next[i]: the first break at or after i.
  const made = (k) => k < f.folded.length && whole.slice(f.from[k], f.to[k]) !== f.folded[k];
  let next = null;
  const reach = (e) => {
    if (!next) {
      next = new Int32Array(whole.length + 1).fill(whole.length);
      for (let i = whole.length - 1; i >= 0; i--) next[i] = ZONE_BREAK.test(whole[i]) ? i : next[i + 1];
    }
    return next[e];
  };
  const sorted = zones.filter(([a, b]) => b > a).map(([a, b]) => {
    let [s, e] = span(f, a, b);
    if (made(b) || made(b - 1)) e = Math.max(e, reach(e));
    return [s - before.length, e - before.length];
  }).sort((x, y) => x[0] - y[0]);
  // sorted, and zones that overlap joined into one, so inZones() can walk them once
  const out = [];
  for (const z of sorted) {
    const last = out[out.length - 1];
    if (last && z[0] <= last[1]) last[1] = Math.max(last[1], z[1]);
    else out.push(z);
  }
  return out;
}

/** Whether an offset is inside one of linkZones' zones. Ask in increasing order: it walks the zones once. */
export function inZones(zones) {
  let k = 0;
  return (at) => {
    while (k < zones.length && zones[k][1] <= at) k++;
    return k < zones.length && at >= zones[k][0];
  };
}

/**
 * Addresses with no scheme that a linkifier still links: a word holding a host and a path, query or port
 * (evil.example/?a=..., acct-[ACCOUNT_1].evil.example/x). The whole word counts, so a subdomain does too. A test per
 * word, not one regex for both, so a long word costs linear time.
 */
function bareHosts(t) {
  const out = [];
  for (const m of t.matchAll(/[^\s<>"'`]+/g)) if (/[\p{L}\p{N}\]]\.[\p{L}\p{N}-]+(?:[/?#]|:\d)/u.test(m[0])) out.push([m.index, m.index + m[0].length]);
  return out;
}

/** Markdown link and image addresses, from "](" to the parenthesis that closes it at any depth (or the end). */
function markdownTargets(t) {
  const out = [];
  // a "](" inside the last address found has an address inside it too, so the scan starts again after it: each
  // character is walked once, where a scan for every "](" of an address that never closes was quadratic
  for (let i = t.indexOf('](', 0), j = 0; i !== -1; i = t.indexOf('](', Math.max(i + 2, j))) {
    let depth = 0;
    j = i + 1;
    for (; j < t.length; j++) {
      const c = t[j];
      if (c === '\\') { j++; continue; }
      if (c === '(') depth++;
      else if (c === ')' && --depth === 0) { j++; break; }
      else if (c === '\n' && t[j + 1] === '\n') break; // a blank line ends it
    }
    out.push([i, Math.min(j, t.length)]);
  }
  return out;
}

// `before`: the raw text just before this piece, when an answer is restored as it streams, so a link opened in an
// earlier piece still counts.
const ANY_FORM = /\[?\b([A-Za-z][A-Za-z_]*?)[ _-](\d+)\b\]?/g;
// address_1 and person-1 without brackets are a variable, a column, a file name: no model writes a placeholder so
const isCode = (m) => /^[a-z][A-Za-z_]*[_-]\d/.test(m);
export function restore(answer, keyObj, { links = false, before = '' } = {}) {
  const map = keyObj?.map ?? keyObj ?? {};
  const ids = new Set(Object.keys(map));
  const text = String(answer);
  const inLink = inZones(links ? [] : linkZones(text, before));
  return text.replace(ANY_FORM, (m, type, n, at) => {
    const id = `${type.toUpperCase()}_${n}`;
    if (inLink(at) || !ids.has(id) || isCode(m)) return m;
    return map[id];
  });
}

/** The ids an answer may use, as restore() reads them ([PERSON_1], Person 1): "Section 2" is one too, so ask the key. */
export const placeholders = (text) => [...String(text).matchAll(ANY_FORM)].filter(([m]) => !isCode(m)).map((m) => `${m[1].toUpperCase()}_${m[2]}`);

const THIN = new Set(['first-name', 'camel', 'said', 'model']);
/**
 * The placeholders found only on thin evidence: every mention of the entity rests on one weak rule (a known first
 * name alone, a CamelCase word, a word before "said", a local model's guess) and nothing else, such as a title, a
 * full name, a label or the user's own list, backs any of them. A firm's policy can hold these for review.
 */
export function weakIds(result) {
  const strong = new Set(), seen = new Set();
  for (const s of result.spans) {
    seen.add(s.id);
    const own = s.sources.filter((x) => x !== 'alias' && x !== 'session');
    if (!(own.length === 1 && THIN.has(own[0]))) strong.add(s.id);
  }
  return [...seen].filter((id) => !strong.has(id));
}
