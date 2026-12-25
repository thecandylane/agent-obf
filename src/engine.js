// scrub(): find what identifies people and organizations, replace each with a placeholder that stays the same for the
// same thing everywhere ([PERSON_1], [ORG_2]), then check the result: every value found, every part of every name and
// every number is looked for again in the output, through the same folding, and replaced if it survived (the leak gate).
// restore(): put the real values back into an answer that uses the placeholders. The key never leaves the caller.

import { fold, deepFold, span, key, digitFold, columnGaps } from './fold.js';
import { CATEGORIES, detectPatterns, isHeadingWord, isPlace, isRole } from './patterns.js';
import { detectNames, detectHandles, detectStrict, nameParts, companyWords, shortNames, isCompany, isFirstName, isGenericWord, isNamePart, isOrdinaryWord, beforePlace, beginsAt, endsSentence } from './names.js';
import { inPhrase } from './phrases.js';
import { termMatcher, parseTermList } from './terms.js';
import { detectStructured, transcriptSpeakers } from './structure.js';
import { NICKNAMES } from './nicknames.js';
import { widen, companyEnd } from './widen.js';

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
const DEPARTMENT = /^(?:HR|IT|QA|PR|AP|AR|US|UK|EU)$/;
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
const LEGAL_FORM = /(?:(?<![,\s])[,\s]+(?:inc|incorporated|llc|l\.l\.c|ltd|limited|corp|corporation|co|lp|llp|lllp|pllc|plc|p\.?c|p\.a|n\.a|gmbh|ag|sa|nv|bv)\.?)+$/i;

// A part of a name of two or more words that is not an ordinary word (thibodeaux of Maria Thibodeaux, cocodrie of
// Cocodrie Holdings) is that name in any case. A part that is one (will, hunter, holdings), or a one-word name (May,
// Grace), still needs its capital.
const wordCount = (v) => v.replace(LEGAL_FORM, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean).length;
// a value written as initials or an acronym with "&" (D.K, W. O, P&G): found again only in that shape, never as dk or pg
const ABBREV = /^\p{Lu}(?:[.&] ?\p{Lu})+\.?$/u;
const shapeOf = (v) => v.replace(/\s|\.$/g, '');
const anyCase = (part, value) => !isOrdinaryWord(part) && wordCount(value) >= 2;

function canonical(type, value) {
  if (type === 'ORG') return `w:${key(value.replace(/['’]s\b/gi, '').replace(LEGAL_FORM, '').replace(/(?<=\p{L}{2})[ \t]+and[ \t]+/giu, ' '))}`; // Dorsey and Hale is Dorsey & Hale
  if (type === 'SECRET') return `SECRET:${value.trim()}`; // case matters: two tokens that differ only in case are two secrets
  const host = /^(?:https?:\/\/)?(?:www\.)?([^\/\s]+?)\/?$/i.exec(value.trim())?.[1];
  if ((type === 'URL' || type === 'DOMAIN') && host) return `HOST:${host.toLowerCase()}`; // https://egret.example and egret.example
  if (type === 'EMAIL' || type === 'URL' || type === 'DOMAIN') return `${type}:${value.trim().toLowerCase()}`;
  if (NUMERIC.has(type)) return `#${key(value)}`; // the same number is one entity whatever it was taken for
  return `w:${key(value.replace(/['’]s\b/gi, ''))}`; // words: Teche Consulting, TECHE CONSULTING, teche-consulting and Teche Consulting's are one
}

/** A company's name with an "and", as it may also be written: Dorsey and Hale for Dorsey & Hale LLP. */
const andForms = (v) => {
  const t = v.replace(/['’]s$/, '').replace(LEGAL_FORM, '');
  if (!/\p{L}{2}[ \t]*(?:&|[ \t]and[ \t])[ \t]*\p{L}{2}/iu.test(t)) return [];
  return [t.replace(/[ \t]*&[ \t]*/g, ' and '), t.replace(/[ \t]+and[ \t]+/gi, ' & ')].map((word) => ({ word, anySep: /,/.test(t) }));
};

/** Every canonical key a value may have, whatever it is taken for: how "Heartland Freight = KEEP" finds its entity. */
export const keepKeys = (v) => new Set(['ORG', 'PERSON', 'URL', 'EMAIL', 'DOMAIN', 'ACCOUNT', 'SECRET'].map((t) => canonical(t, v)));

/**
 * What to write in a word list ("... = KEEP") so that an entity (of result.entities) is left in: its fullest value that
 * stands for it by itself. Null when none does ("Maria", of a Maria Thibodeaux: another Maria would be left in too).
 */
export const keepWord = (e) => e.values.map((v) => v.replace(/['’]s$/, '').replace(/(?<=\w{2})\.$/, '').trim())
  .filter((v) => keepKeys(v).has(e.key)).sort((a, b) => b.length - a.length)[0] ?? null;

/** Overlapping spans become one, named after the stronger type. But a number and the street read on from its last digits
 *  (555-0142, and Main Street on the next line) stay two: the stronger one keeps the digits. */
function merge(spans, text) {
  const byStart = (a, b) => a.start - b.start || b.end - a.end;
  const todo = spans.filter((s) => s.end > s.start).sort(byStart), out = [];
  const own = (s) => ({ ...s, at: [s.start, s.end], sources: new Set(s.sources ?? [s.source]) }); // `at`: where the find stood that gave the entity
  const cut = (s, start, end) => ({ ...s, start, end, entity: canonical(s.type, text.slice(start, end)) });
  for (let i = 0; i < todo.length; i++) {
    const s = todo[i], cur = out.at(-1);
    if (cur && s.start < cur.end) {
      const ps = PRIORITY[s.type] ?? 5, pc = PRIORITY[cur.type] ?? 5;
      const over = s.end > cur.end && s.start > cur.start, first = s.start === cur.start && s.end < cur.end; // cur goes on in s, or begins with it
      if ((over || (first && ps > pc)) && !/\p{L}/u.test(text.slice(s.start, Math.min(s.end, cur.end)))) {
        const [long, from] = over ? [s, cur.end] : [cur, s.end], before = text.slice(cur.start, s.start), after = text.slice(from, long.end);
        const words = /^[,;.:)]*\s+(?=.*\p{L})/su.exec(after);
        // the digits are the house number: 985 555 0142 12 Quay Street
        if (over && /\s$/.test(before) && ((words && /^[ \t]/.test(after)) || (ps > pc && /\p{L}/u.test(before)))) {
          const a = before.replace(/[\s,;(]+$/, '');
          if (a) out[out.length - 1] = own(cut(cur, cur.start, cur.start + a.length)); else out.pop();
          out.push(own(s));
          continue;
        }
        if (words) {
          if (first) out[out.length - 1] = own(s);
          const rest = cut(long, from + words[0].length, long.end), j = todo.findIndex((x, k) => k > i && byStart(rest, x) < 0);
          if (long.type !== 'ADDRESS' || /\p{Lu}/u.test(after)) todo.splice(j < 0 ? todo.length : j, 0, rest);
          continue;
        }
      }
      if (s.end > cur.end) cur.end = s.end;
      // same strength: what the user listed, then what an earlier document of the session found, wins over a rule
      // a name inside a company's own name is the company's (Johnson & Johnson Inc., Ernst & Young LLP)
      const inOrg = s.type === 'PERSON' && s.end <= cur.end && (cur.source === 'org-suffix' || (cur.type === 'ORG' && (cur.source === 'alias' || cur.source === 'company' || cur.source === 'session' || (cur.source === 'model' && !KNOWN[s.source])) && s.end - s.start < cur.end - cur.start));
      const same = s.start === cur.start && s.end === cur.end;
      const isOrg = same && s.firm && cur.type === 'PERSON' && !KNOWN[cur.source]; // by and between Teche Partners LP
      const wasOrg = same && cur.firm && cur.type === 'ORG' && s.type === 'PERSON' && !KNOWN[s.source];
      // a name part found inside a longer value is that value's: "dave" in @U02DAVE_OKAFOR is not Dave Reinhardt
      // nor is a session's Thibodeaux (Maria) the whole of Paul Thibodeaux: linkSession decides who that is
      const inside = ((s.source === 'session' && WORDY.has(cur.type) && (s.part || cur.source !== 'session')) || (s.source === 'alias' && cur.source !== 'alias')) && s.end <= cur.end && s.end - s.start < cur.end - cur.start;
      const inLink = s.end <= cur.end && NUMERIC.has(s.type) && /^(?:URL|EMAIL|DOMAIN)$/.test(cur.type); // the number in a link is the link's
      if (isOrg || (!inOrg && !wasOrg && !inside && !inLink && (ps > pc || (ps === pc && (KNOWN[s.source] ?? 0) > (KNOWN[cur.source] ?? 0))))) Object.assign(cur, { type: s.type, category: s.category, source: s.source, entity: s.entity, firm: s.firm, at: [s.start, s.end] });
      cur.sources.add(s.source);
    } else out.push(own(s));
  }
  for (const s of out) {
    const t = text.slice(s.start, s.end);
    if (/\w{2}\.$/.test(t) || (s.type !== 'SECRET' && /^[^[(]*[\])]$/.test(t))) s.end--; // a sentence's full stop and the bracket around a value stay
    else if (WORDY.has(s.type) && /[\p{L}\d.]['’]s$/iu.test(t)) s.end -= 2; // and so does the 's of "Maria's file"
    // a number with more text around it is not that number: they would share a placeholder, and both restore as the longer
    if (!WORDY.has(s.type) && (s.start !== s.at[0] || s.end !== s.at[1])) s.entity = canonical(s.type, text.slice(s.start, s.end));
  }
  return out;
}

// "Johnson, Mike" is Mike Johnson
const firstNameFirst = (v) => v.replace(/^([^,&]+),[ \t]*(\p{Lu}[\p{L}'’.-]*(?:[ \t]+\p{Lu}[\p{L}'’.-]*)?)$/u, '$2 $1');
/** A name as its words: `parts` (nameParts, the first name first), `kind` (company words), the `initial` of a first name
 *  not given, a firm's `partners` that do not stand for it alone (the Hale and Baker of Dorsey, Hale & Baker), and whether it has
 *  a legal form (`legal`) or is a well-known company's (`listed`) or a person's, given in full (`person`). */
function nameOf(v, type) {
  const org = type === 'ORG', cut = org ? v.search(/,|&|(?<=[ \t])and(?=[ \t])/i) : -1;
  const parts = nameParts(type === 'PERSON' ? firstNameFirst(v) : v), first = cut < 0 ? [] : nameParts(v.slice(0, cut)), kind = companyWords(v);
  const pair = first.length === 1 && parts.length === 2 && !kind.length && !LEGAL_FORM.test(v); // Dorsey & Hale: a lone Dorsey may be the person
  return { parts, kind, legal: org && LEGAL_FORM.test(v.replace(/['’]s$/, '')), initial: /^(?:\p{Lu}\p{Ll}{1,3}\.?\s+)?(\p{Lu})\.\s*\p{Lu}/u.exec(v)?.[1].toLowerCase(),
    partners: pair ? parts : first.length ? parts.filter((p) => !first.includes(p)) : [], listed: org && isCompany(v.replace(/['’]s$/, '').replace(LEGAL_FORM, '')),
    person: type === 'PERSON' && parts.length >= 2 && isFirstName(parts[0]) && !/&|[ \t]and[ \t]/i.test(v) };
}
/**
 * Whether one name may be a shorter way to write another: each of its words is in it (or a nickname for its first name,
 * or its initial). Thibodeaux and M. Thibodeaux may be Maria Thibodeaux, and Teche Consulting Teche Consulting Group.
 * Paul Thibodeaux is not Maria Thibodeaux, Heron Shipping not Heron Quay Holdings, Baker Consulting not Paul Baker, a
 * company with its legal form not a longer one (Egret Energy LLC beside Egret Energy Partners LLC), and a well-known
 * company not one of its departments: Boeing is The Boeing Company, not Boeing Capital Management.
 */
const SAME_FIRM = new Set('company group holding holdings bank corporation incorporated international financial stores'.split(' '));
const apart = (a, b) => a.listed && !(b.parts.length === a.parts.length && b.kind.every((w) => a.kind.includes(w) || SAME_FIRM.has(w) || LEGAL_FORM.test(` ${w}`)));
const shortOf = (a, b) => !apart(a, b) && !(a.legal && fuller(a, b)) && a.kind.every((w) => b.kind.includes(w)) && a.parts.every((p, i) => b.parts.includes(p) || (i === 0 && b.parts.length > 1 && shortForms(b.parts[0]).includes(p)))
  && (!a.initial || a.initial === b.parts[0]?.[0]);
const fuller = (a, b) => b.parts.length > a.parts.length || (b.parts.length === a.parts.length && b.kind.length > a.kind.length);
/** A firm named after a person: Baker Consulting, next to Paul Baker. "Baker" alone is the person. */
const namedAfter = (a, b, type) => type === 'PERSON' && a.kind.length > 0 && b.kind.length === 0 && a.parts.every((p) => b.parts.includes(p));
/** A person named in full whose name a company has in its own: Derek Stanley, next to Derek Stanley Writing Services. */
const holds = (org, name) => name.person && name.parts.every((p) => org.parts.includes(p));

/**
 * Who owns each name part. A full name (one that is not a shorter way to write a longer name here) claims its parts; a
 * part claimed by one entity only is that entity's alias. A part two entities claim ("Teche" in Teche Consulting Group
 * and Teche Marine LLC; "Maria" with two Marias) belongs to neither: a lone mention of it is still hidden, as its
 * own placeholder, but never merged into one of them, so restore can't put the wrong name back. Nor does a firm claim
 * the names of its later partners, or those of a person its name holds.
 */
function partOwners(items) {
  const claims = new Map(); // part → Map(entity → longest span)
  const byPart = new Map(); // part → the names that have it, so the "inside a longer name" test looks only there
  // one entry per distinct name: a document naming the same person thousands of times made this quadratic
  const names = new Map();
  const id = (it) => `${it.s.type === 'PERSON'}\u0000${it.name.legal}\u0000${it.name.parts.join('\u0000')}\u0001${it.name.kind.join('\u0000')}`;
  for (const it of items) { const k = id(it); if (!names.has(k)) names.set(k, { name: it.name, type: it.s.type }); }
  for (const x of names.values()) for (const p of new Set(x.name.parts)) { if (!byPart.has(p)) byPart.set(p, []); byPart.get(p).push(x); }
  const subCache = new Map(); // a name → the parts it does not claim, or true when it is a shorter way to write another
  for (const it of items) {
    const k = id(it), n = it.name;
    if (!n.parts.length) continue;
    if (!subCache.has(k)) {
      const sub = byPart.get(n.parts[0]).some((o) => (fuller(n, o.name) && !(n.person && o.type !== 'PERSON') && shortOf({ ...n, initial: null }, o.name)) || namedAfter(n, o.name, o.type));
      const theirs = (p) => byPart.get(p).some((o) => holds(n, o.name));
      subCache.set(k, sub || (it.s.type === 'ORG' ? new Set([...n.partners, ...n.parts.filter(theirs)]) : null));
    }
    const not = subCache.get(k);
    if (not === true) continue;
    for (const p of n.parts) {
      if (!claims.has(p)) claims.set(p, new Map());
      if (not?.has(p)) continue;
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
  const wordy = spans.filter((s) => WORDY.has(s.type)).map((s) => ({ s, name: nameOf(text.slice(s.start, s.end), s.type) }));
  const owner = partOwners(wordy);
  for (const { s, name } of wordy) {
    const { parts } = name;
    // "Revenue Management" is not "Corporate Revenue Analytics" in a text about revenue
    if (s.type === 'ORG' && parts.every((p) => plain(p, [0, 1], 'ORG'))) continue;
    const owners = new Set(parts.map((p) => owner.get(p)));
    if (parts.length && owners.size === 1) {
      const o = [...owners][0];
      // an initial says which first name: "B. Bodén" is not "Gunnar Bodén" (his brother, say), "G. Bodén" may be
      if (o && o !== s && shortOf(name, nameOf(text.slice(o.start, o.end), o.type))) Object.assign(s, { entity: o.entity, type: o.type });
    }
  }
  linkSession(wordy, text, st);
}

/**
 * A name an earlier text of the session gave shorter or fuller is that entity's: "Maria", then "Maria Thibodeaux", then
 * "Thibodeaux". Not "Paul Thibodeaux" after "Maria Thibodeaux", and not when two names here could be the one.
 */
function linkSession(wordy, text, st) {
  if (!st.ents.size) return;
  const full = new Map(); // an entity new to the session → its fullest name here
  for (const { s, name } of wordy) if (!st.ents.has(s.entity) && name.parts.length) { const cur = full.get(s.entity); if (!cur || fuller(cur, name)) full.set(s.entity, name); }
  const to = new Map(), from = new Map();
  for (const [key, name] of full) {
    const may = new Set(name.parts.map((p) => st.parts.get(p)).filter((e) => e?.full && !holds(e.full, name) && !holds(name, e.full) && (shortOf(name, e.full) || shortOf(e.full, name))));
    if (may.size !== 1) continue;
    const e = [...may][0];
    to.set(key, e);
    from.set(e, (from.get(e) ?? 0) + 1);
  }
  for (const { s } of wordy) { const e = to.get(s.entity); if (e && from.get(e) === 1) Object.assign(s, { entity: e.key, type: e.type }); }
}

/**
 * A name does not run over the end of its sentence. "Daniel Morris. This", from "My name is Daniel Morris. This is about", is
 * Daniel Morris; what follows stays a find when a word of it is no ordinary one. Restore writes a placeholder's fullest
 * value at each of its mentions, so one find that is too long would spoil all of them.
 */
function cutSentences(spans, text) {
  return spans.flatMap((s) => {
    if (!WORDY.has(s.type) || KNOWN[s.source] || s.source === 'encoded') return [s];
    const v = text.slice(s.start, s.end), out = [];
    let at = 0;
    for (const m of v.matchAll(/(?<![\p{L}'’-])(\p{L}[\p{L}'’-]*\.)\s+(?=(\S+))/gu)) {
      if (!endsSentence(m[1], m[2])) continue;
      out.push([at, m.index + m[1].length - 1]);
      at = m.index + m[0].length;
    }
    if (!out.length) return [s];
    out.push([at, v.length]);
    return out.flatMap(([a, b], i) => {
      if (i > 0) {
        const w = [...v.slice(a, b).matchAll(/\p{Lu}\p{Ll}[\p{L}'’-]*/gu)].find((x) => !x[0].toLowerCase().split(/['’]s$|-/).every((p) => !p || isOrdinaryWord(p)));
        if (!w) return [];
        a += w.index;
      }
      return [{ ...s, start: s.start + a, end: s.start + b }];
    });
  });
}

/** Cuts a name that runs into the next column of a table ("Client: Maria Thibodeaux | Oncology", its two cells parted by a tab). */
function cutColumns(spans, f, text) {
  const gaps = [...columnGaps(f)].map(([a, b]) => [f.from[a], f.to[b - 1]]);
  if (!gaps.length) return spans;
  return spans.flatMap((s) => {
    const inside = WORDY.has(s.type) && !KNOWN[s.source] && s.source !== 'encoded' && /\s{2}|\t/.test(text.slice(s.start, s.end)) ? gaps.filter(([a, b]) => a > s.start && b < s.end) : [];
    if (!inside.length) return [s];
    let at = s.start;
    return [...inside, [s.end]].map(([a, b]) => { const p = { ...s, start: at, end: a }; at = b; return p; })
      .filter((p) => text.slice(p.start, p.end).toLowerCase().split(/[^\p{L}'’]+/u).some((w) => w && !isGenericWord(w) && (isNamePart(w) || !isOrdinaryWord(w))));
  });
}

/** A title is no part of a name: "Mr. Brian Munoz", from "Agent: Mr. Brian Munoz", would be restored at every "Brian Munoz". */
const TITLES = new Set('mr mrs ms mx miss dr prof professor rev reverend hon sen rep gov capt lt sgt det atty sir madam judge'.split(' '));
function offTitles(spans, text) {
  for (const s of spans) {
    if (s.type !== 'PERSON' || KNOWN[s.source] || s.source === 'encoded') continue;
    for (let m; (m = /^(\p{L}+)\.?[ \t]+(?=\p{Lu})/u.exec(text.slice(s.start, s.end))) && TITLES.has(m[1].toLowerCase());) s.start += m[0].length;
  }
  return spans;
}

/**
 * The first word of a sentence, a line or a list's item has a capital whatever it is, and so has every word of a line of
 * capitals: "Confirmed Egret Energy LLC" is Egret Energy LLC when that is found after another word, by a model, or in an
 * earlier text of the session. Not when the longer name also stands inside a sentence.
 */
function trimStarts(spans, text, st) {
  const inside = new Map(), after = new Map(); // a name → whether it also stands inside a sentence; the words it stands after
  const names = spans.filter((s) => WORDY.has(s.type) && s.source !== 'encoded');
  const keyAt = (s, start) => canonical(s.type, text.slice(start, s.end));
  const wordBefore = (at) => /[\p{L}'’-]*[ \t]*$/u.exec(text.slice(Math.max(0, at - 40), at))[0].trim().toLowerCase();
  for (const s of names) {
    const k = keyAt(s, s.start);
    if (!inside.get(k)) inside.set(k, !beginsAt(text, s.start));
    if (!after.has(k)) after.set(k, new Set());
    after.get(k).add(s.source === 'model' ? '' : wordBefore(s.start));
  }
  for (const s of names) {
    if (KNOWN[s.source] || s.name) continue;
    const loud = /^[^\p{Ll}]+$/u.test(text.slice(s.start, s.end));
    if (!loud && !beginsAt(text, s.start)) continue;
    const key0 = keyAt(s, s.start);
    if (!loud && inside.get(key0)) continue;
    let start = s.start;
    for (let i = 0; i < 4; i++) {
      const m = /^(\p{Lu}[\p{L}'’-]*)[ \t]+(?=\p{Lu})/u.exec(text.slice(start, s.end));
      if (!m || !isOrdinaryWord(m[1].toLowerCase()) || (s.type === 'PERSON' && isNamePart(m[1].toLowerCase()))) break;
      start += m[0].length;
      const k = keyAt(s, start);
      const seen = after.get(k) && (after.get(k).size > 1 || !after.get(k).has(m[1].toLowerCase()));
      if (k !== key0 && nameParts(text.slice(start, s.end)).length && (seen || st.ents.has(k))) { s.start = start; break; }
    }
  }
}

/** Quotes around a value are the text's own: {"address": "12 Main Street"} stays JSON. */
function unquote(spans, text) {
  for (const s of spans) {
    const m = /^(["“]?)[^"“”]+(["”]?)$/.exec(text.slice(s.start, s.end));
    if (m && ((m[1] && m[2]) || s.type !== 'SECRET')) { s.start += m[1].length; s.end -= m[2].length; }
  }
}

/**
 * A person found partly inside a well-known company's name is a slip of the name rules: "Locker Line" in "Foot Locker
 * Line Review", "Fargo Senior" in "a Wells Fargo Senior Credit Officer". What stands after the company stays a find when
 * a word of it is no ordinary one. The same where a label or a sentence names one ("contact XYZ Corporation's Logistics
 * Department").
 */
function offCompanies(spans, text) {
  const inside = new Map(); // where a word of a company's name starts → the company
  for (const s of spans) if (s.source === 'org-suffix' && s.firm && LEGAL_FORM.test(text.slice(s.start, s.end).replace(/['’]s$/, ''))) inside.set(s.start, s);
  for (const s of spans) if (s.source === 'company') for (const m of text.slice(s.start, s.end).matchAll(/[\p{L}\p{N}]\S*/gu)) inside.set(s.start + m.index, s);
  return spans.flatMap((s) => {
    const co = s.type === 'PERSON' && !KNOWN[s.source] ? inside.get(s.start) : null;
    if (!co || s.end <= co.end) return [s];
    const at = s.start === co.start, name = text.slice(co.start, co.end);
    if (at && !/\s/.test(name) && isFirstName(name.toLowerCase())) return [s]; // Ford Thibodeaux is a person
    const w = [...text.slice(co.end, s.end).matchAll(/\p{Lu}[\p{L}'’-]*/gu)].find((x) => !isOrdinaryWord(x[0].toLowerCase().replace(/['’]s$/, '')));
    return !w ? [] : at && co.source === 'company' ? [s] : [{ ...s, start: co.end + w.index }];
  });
}

/**
 * A find that holds two parties is two finds: "Teche Marine LLC and Cocodrie Holdings LLC", taken as one name by a
 * model or by the rule for a contract's defined terms, is cut where a company's own name starts right after the "and"
 * (names.js decides that), or where each side was also found alone. "Remy Guidry, Teche Consulting Group" is a person
 * and a company. Without a legal form to go by, "Heron Shipping and Pelican Foods" are two where one of them stands
 * alone elsewhere, or where they end a list ("Egret Energy, Heron Shipping and Pelican Foods").
 */
function cutParties(spans, text, st) {
  const starts = new Map(), ends = new Set(), firms = new Set(), alone = new Set(); // where names start and end, where companies end, every name found
  const names = spans.filter((s) => WORDY.has(s.type));
  const keyOf = (type, a, b) => canonical(type, text.slice(a, b));
  for (const s of names) {
    if (!starts.has(s.start)) starts.set(s.start, []);
    starts.get(s.start).push(s); ends.add(s.end);
    if (s.type === 'ORG') firms.add(s.end);
    alone.add(keyOf(s.type, s.start, s.end));
  }
  const known = (a, b) => /[ \t]/.test(text.slice(a, b).replace(LEGAL_FORM, '')) && (alone.has(keyOf('ORG', a, b)) || st.ents.has(keyOf('ORG', a, b)));
  const odd = (a, b) => nameParts(text.slice(a, b)).some((p) => !isOrdinaryWord(p));
  return spans.flatMap((s) => {
    if (!WORDY.has(s.type) || KNOWN[s.source] || s.whole || s.source === 'company') return [s];
    const out = [];
    let at = s.start;
    for (const m of text.slice(s.start, s.end).matchAll(/(?:,|(?<![ \t,]))[ \t]+(?:and|AND|&)[ \t]+|(,)[ \t]+/g)) {
      const a = s.start + m.index, b = a + m[0].length;
      const next = (starts.get(b) ?? []).filter((x) => x.end <= s.end || x.source === 'org-suffix');
      const firm = next.some((x) => x.source === 'org-suffix');
      let two = m[1] ? firm && (s.type === 'PERSON' ? /\p{L}[ \t]+\p{L}/u.test(text.slice(at, a)) : ends.has(a)) : firm || (ends.has(a) && next.some((x) => x.end === s.end && (s.type !== 'ORG' || x.type === 'ORG' || /[ \t]/.test(text.slice(b, x.end)))));
      if (!two && !m[1] && s.type === 'ORG' && nameParts(text.slice(at, a)).length && nameParts(text.slice(b, s.end)).length) {
        const comma = /,[ \t]+$/.exec(text.slice(Math.max(0, at - 3), at)), long = (a, b) => /[ \t]/.test(text.slice(a, b));
        const listed = comma && firms.has(at - comma[0].length) && long(at, a) && long(b, s.end);
        two = listed || known(b, s.end) || (known(at, a) && odd(b, s.end));
      }
      if (!two) continue;
      out.push({ ...s, start: at, end: a });
      at = b;
    }
    return at === s.start ? [s] : [...out, { ...s, start: at }];
  });
}

/**
 * A company's short name is that company: Teche Consulting with Teche Consulting Group, Pelican Grove with Pelican
 * Grove Foods, Inc. Only when the text names one longer company that starts so and goes on in nothing but words company
 * names end in (names.js shortNames), and never when the short one has a legal form of its own (Egret Energy, Inc.
 * beside Egret Energy Services LLC) or an earlier text of the session knows it.
 */
function linkShortNames(spans, text, st) {
  const longer = new Map(), own = new Set(); // a short name's entity → the longer names' entities; entities with a legal form
  for (const s of spans) {
    if (s.type !== 'ORG') continue;
    const v = text.slice(s.start, s.end);
    if (LEGAL_FORM.test(v)) own.add(s.entity);
    for (const short of shortNames(v)) {
      const k = canonical('ORG', short);
      if (k === s.entity || apart(nameOf(short, 'ORG'), nameOf(v, 'ORG'))) continue;
      if (!longer.has(k)) longer.set(k, new Set());
      longer.get(k).add(s.entity);
    }
  }
  const roots = new Map();
  const rootOf = (e) => {
    if (roots.has(e)) return roots.get(e);
    const up = own.has(e) || st.ents.has(e) ? [] : [...new Set([...(longer.get(e) ?? [])].map(rootOf))];
    roots.set(e, up.length === 1 ? up[0] : e);
    return roots.get(e);
  };
  for (const s of spans) {
    if (!longer.has(s.entity) || KNOWN[s.source]) continue;
    // a person's name is a company's short name only when it starts with no first name: Pelican Grove, not Henry Ford
    if (s.type !== 'ORG' && !(s.type === 'PERSON' && !isFirstName(text.slice(s.start, s.end).split(/[^\p{L}]+/u)[0].toLowerCase()))) continue;
    const to = rootOf(s.entity);
    if (to !== s.entity) Object.assign(s, { entity: to, type: 'ORG', category: 'orgs' });
  }
}

/** Pieces of one name side by side are one mention: Heron and Quay, of Heron Quay Holdings, give [ORG_1], not [ORG_1] [ORG_1]. */
function joinPieces(spans, text) {
  const out = [];
  let before = new Set(); // the parts of the last one
  for (const s of spans) {
    const last = out.at(-1), parts = WORDY.has(s.type) ? nameParts(text.slice(s.start, s.end)) : [];
    if (last && last.entity === s.entity && WORDY.has(s.type) && /^[ \u00a0]$/.test(text.slice(last.end, s.start)) && !parts.some((p) => before.has(p))) {
      last.end = s.end;
      for (const x of s.sources) last.sources.add(x);
      for (const p of parts) before.add(p);
      continue;
    }
    out.push(s);
    before = new Set(parts);
  }
  return out;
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
  for (const s of spans) if (s.type === 'PERSON') { const parts = nameParts(firstNameFirst(text.slice(s.start, s.end))); if (parts.length) people.push({ s, parts }); }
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
  if (WORDY.has(type) && ws.length === 3 && /^(?:&|and)$/i.test(ws[1]) && /^\p{Lu}/u.test(ws[0]) && /^\p{Lu}/u.test(ws[2])) return `${ws[0][0]}&${ws[2][0]}`;
  if (type === 'PERSON') {
    if (ws.length < 2 || ws.length > 4 || ws.includes('&') || !ws.every((w) => /^\p{Lu}/u.test(w))) return null;
    return ws.map((w) => w[0]).join('.');
  }
  if (type !== 'ORG') return null;
  const sig = ws.filter((w) => !/^(?:&|and|of|the|for|de|du|la|y)$/i.test(w));
  if (sig.length > 6 || !sig.every((w) => /^\p{Lu}/u.test(w))) return null;
  return sig.length >= 3 ? sig.map((w) => w[0]).join('') : null;
}

/** Words a found value brings with it: a person's or organization's name parts, an email's name, a domain's name. */
// A word of a longer name that the text itself also uses as a plain word does not stand for the name: after "Customer
// Success Team", in a text about "the customer", the Customer of a heading is not that team. It still does next to
// another word of the name (Customer Success). A person's own names always count: Grace Okonkwo is Grace, grace
// period or not. Nor does a word that is only a heading or a role (the Client of GestureTrade Client Services).
const plainWords = (text) => {
  const lower = new Set(text.match(/(?<![\p{L}\p{N}@._/-])\p{Ll}[\p{Ll}'’]{2,}(?![.-]?[\p{L}\p{N}@_/])/gu)); // not the cam of cam.dubois@
  // nor does the place in a firm's name: the America of Mercer North America, Inc.
  return (p, parts, type) => parts.length > 1 && (type === 'ORG' && isPlace(p) || ((lower.has(p) || lower.has(`${p}s`) || isGenericWord(p)) && isOrdinaryWord(p) && !(type === 'PERSON' && isNamePart(p))));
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
  const owner = partOwners(spans.filter(parted).map((s) => ({ s, name: nameOf(text.slice(s.start, s.end), s.type) })));
  for (const s of spans) {
    const v = text.slice(s.start, s.end);
    if (parted(s)) {
      // a part two entities share is still found everywhere, but as its own entity. A person the text names in lower
      // case ("mike donnelly") is found in lower case too ("ask mike").
      const caps = s.type !== 'PRIVATE' && !(s.source === 'first-name' && /^\p{Ll}/u.test(v));
      const parts = [...new Set(nameParts(v))];
      for (const p of parts) {
        const o = owner.get(p), to = o ?? s; // "Baker" of Baker Consulting is Paul Baker, when the text names him
        list.push({ word: p, plain: plain(p, parts, s.type), type: to.type, entity: o === null ? `w:${key(p)}` : to.entity, source: 'alias', category: to.category, capsOnly: caps && !anyCase(p, v) });
      }
      // a company's first words, without the ones company names end in: Heron Quay, of Heron Quay Holdings, Inc
      if (s.type === 'ORG') for (const short of shortNames(v)) {
        if (apart(nameOf(short, 'ORG'), nameOf(v, 'ORG'))) continue;
        const k = `short:${canonical('ORG', short)}`;
        if (!abbr.has(k)) abbr.set(k, { item: { word: short, type: 'ORG', source: 'alias', category: s.category, capsOnly: true }, entities: new Set() });
        abbr.get(k).entities.add(s.entity);
      }
      if (s.type === 'ORG') for (const x of andForms(v)) list.push({ ...x, type: 'ORG', entity: s.entity, source: 'alias', category: s.category, capsOnly: true });
      // an acronym in parentheses right after: Teche Consulting Group (TCG)
      const ac = text.slice(s.end, s.end + 12).match(/^\s*\(([A-Z]{2,6})\)/);
      // ...but not a person's job title: Marguerite Thibodeaux (CFO), Gregory Tan (SVP), nor a department (HR). Letters that
      // are not the person's initials are a name of their own: Renata Fields (GM), of General Mills
      const theirs = ac && (s.type !== 'PERSON' || abbreviationOf('PERSON', v)?.replaceAll('.', '') === ac[1]);
      if (ac && (theirs || !(ROLE.test(ac[1]) || DEPARTMENT.test(ac[1])))) list.push({ word: ac[1], type: theirs ? s.type : 'ORG', entity: theirs ? s.entity : `w:${key(ac[1])}`, source: 'alias', category: s.category, capsOnly: true, exact: true });
      // the short name a table cell or a bracket gives right after a full name: Rajesh Iyer | Raj |, Wells Hartman
      // (Welly). In a cell it must be a short form of the first name; in brackets it must start like it.
      const first = s.type === 'PERSON' && wordCount(v) >= 2 ? nameParts(firstNameFirst(v))[0] : null;
      const nm = first && text.slice(s.end, s.end + 20).match(/^[ \t]*(?:\|[ \t]*|([("“]))(\p{Lu}\p{Ll}{1,11})(?=[ \t]*(?:\||[)"”]))/u);
      if (nm && (shortForms(first).includes(nm[2].toLowerCase()) || (nm[1] && nm[2].slice(0, 2).toLowerCase() === first.slice(0, 2)))) {
        const k = `nick:${nm[2].toLowerCase()}`;
        if (!abbr.has(k)) abbr.set(k, { item: { word: nm[2], type: s.type, source: 'alias', category: s.category, capsOnly: true }, entities: new Set() });
        abbr.get(k).entities.add(s.entity);
      }
    }
    if (s.type === 'EMAIL' || s.type === 'URL' || s.type === 'DOMAIN') {
      const one = v.replace(/\s+/g, ' '); // a long blank in it would be read again from each of its places
      const host = (s.type === 'EMAIL' ? one.split(/@|\s+at\s+|\[at\]|\(at\)/i).pop() : one.replace(/^[a-z]+:\/\/|^www\./i, '').split(/[/?#:]/)[0]).toLowerCase();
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
  if (item?.shape) return shapeOf(raw) === item.word && !(/\d\s*$/.test(f.text.slice(Math.max(0, h.start - 3), h.start)) && (/^[AP]\.M$/.test(item.word) || /^\.(?:\s?[\d§]|[A-Z]\.|\s[A-Z]\.\s?§)/.test(f.text.slice(h.end, h.end + 6)))); // not 10 A.M., not 347 U.S. 483 or 15 U.S.C.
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
    if (v.trim().length >= 2 && !ABBREV.test(v)) st.names.add([{ word: v }, ...(e.type === 'ORG' ? andForms(v) : [])].map((x) => ({ ...x, type: e.type, entity: e.key, source: 'session', category: 'session' })));
    if (wordCount(v) >= 2) st.multi.add(e);
    const name = nameOf(v, e.type);
    if (name.parts.length && (!e.full || fuller(e.full, name))) e.full = name;
    // a part is the entity's while no other entity has it, but for a firm named after a person. The Baker of Dorsey, Hale
    // & Baker and the Boeing of Boeing Capital Management are no short names for those.
    for (const p of name.parts) {
      const had = st.parts.get(p), other = name.partners.includes(p) || (e.type === 'ORG' && ((!name.listed && apart(nameOf(p, 'ORG'), name)) || (had && holds(name, had.full))));
      if (!st.parts.has(p)) { st.parts.set(p, other ? null : e); st.partWords.add([{ word: p, type: e.type, entity: p }]); } else if (other) continue;
      else if (had && had !== e && (namedAfter(had.full, e.full, e.type) || (had.type === 'ORG' && holds(had.full, name)))) st.parts.set(p, e);
      else if (had !== e && !(had && namedAfter(name, had.full, had.type))) st.parts.set(p, null);
    }
  }
  if (st.gate) gateAdd(st.gate, e, v);
}
// the parts of a session's earlier names ("Maria", "Thibodeaux"): the entity's when one earlier entity has it, and otherwise
// a name of its own, as in one document
function sessionParts(f, st, plain) {
  const out = [];
  for (const h of st.partWords(f, span)) {
    const e = st.parts.get(h.word);
    if (!e) {
      if (!plain(h.word, [0, 1], h.type) && wordHit(f, h, { type: h.type, capsOnly: isOrdinaryWord(h.word) })) out.push({ ...h, entity: `w:${key(h.word)}`, source: 'session', part: true });
      continue;
    }
    if (e.plain.has(h.word) || plain(h.word, st.multi.has(e) ? [0, 1] : [0], e.type)) continue;
    const item = { word: h.word, type: e.type, capsOnly: e.type !== 'PRIVATE' && e.type !== 'HANDLE' && !(st.multi.has(e) && !isOrdinaryWord(h.word)) };
    if (wordHit(f, h, item)) out.push({ ...h, type: e.type, entity: e.key, source: 'session', part: true });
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
// Ciphertext has stretches that read as text by chance ("LoSq~Va{P9hEkv"), and the gateway refused a real signature for
// one now and then. A stretch under 24 characters counts only with a plain piece in it as long as an SSN.
export const readsAsText = (stretch) => stretch.length >= 24 || /[\p{L}\p{N} .,:@'’-]{11}/u.test(stretch);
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
      runs.push(...(new TextDecoder().decode(bytes).match(TEXT_RUN) ?? []).filter(readsAsText));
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
  if (!opts.strict) { // Cash Flow, Health Insurance: no name, unless a person, a list, a model or a table's header says so
    const phrase = inPhrase(text);
    spans = spans.filter((s) => !(/^(?:PERSON|ORG)$/.test(s.type) && !KNOWN[s.source] && !/^(?:model|speaker|encoded|company|column|key)$/.test(s.source) && phrase(s.start, s.end)));
  }
  spans = offCompanies(offTitles(cutSentences(cutColumns(spans, f, text), text), text), text);
  trimStarts(spans, text, st);
  unquote(spans, text);
  spans = cutParties(spans, text, st);
  for (const s of spans) {
    if (s.type === 'ORG') s.end = companyEnd(text, s.end); // first, so that "Teche Consulting" with its Group is Teche Consulting Group
    s.entity ??= canonical(s.type, s.name ?? text.slice(s.start, s.end)); // a nickname's `name` is the full name
  }
  linkShortNames(spans, text, st);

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
  widen(spans, text);
  unquote(spans, text);
  for (const s of spans) if (s.code && WORDY.has(s.type)) { s.type = 'ID'; s.entity = canonical('ID', text.slice(s.start, s.end)); }
  spans = merge(spans, text);
  linkMentions(spans, text, st, plain);
  spans = joinPieces(spans, text);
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
  const residual = merge([...detectPatterns(fb, on, span), ...detectNames(fb, on, span)], blank)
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
    listed: terms.map((t) => ({ id: typeOf(t.type), type: typeOf(t.type), values: [t.word] })), // the caller's own words, found or not
    get entities() { return now(); },
    // each placeholder restores to its fullest form: "Maria Thibodeaux", not "Maria's" or "Maria"; a sentence's
    // full stop stays with the sentence ("Egret Energy LLC." restores as "Egret Energy LLC")
    get key() {
      return (map ??= { version: 1, map: Object.fromEntries(now().map((e) => [e.id, fullest(e.values)])) });
    },
    gate,
    residual,
    left: [...left], // values found and left in because `keep` or a KEEP word says so
    counts,
    // pass this back as opts.session for the next document of the same session
    session,
  };
}

/** The fullest way a name was written, without a possessive. Its plural ("the two Daves") is not fuller. */
function fullest(values) {
  const all = new Set(values.map((v) => v.replace(/['’]s$/, '').replace(/(?<=\w{2})\.$/, '')));
  const plural = (v) => (/s$/.test(v) && all.has(v.slice(0, -1))) || (/es$/.test(v) && all.has(v.slice(0, -2)));
  return [...all].filter((v) => !plural(v)).sort((x, y) => y.length - x.length)[0];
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
  const merged = merge(hits.map((h) => ({ ...h, source: 'gate' })), out);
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
  const made = (k) => k < f.folded.length && whole.slice(f.from[k], f.to[k]) !== f.folded[k];
  // read once more with the escaped breaks filled in: a line break and &#10; are no blank line, so they end no link
  const filled = f.folded.replace(/[\s"'`>)]/g, (c, k) => (made(k) ? '_' : c));
  const zones = [...new Set([f.folded, filled])].flatMap((t) => [...LINK_ZONES.flatMap((re) => [...t.matchAll(re)].map((m) => [m.index, m.index + m[0].length])), ...markdownTargets(t), ...bareHosts(t)]);
  // An escape that folds to a space, a line break, a quote or a ")" (&#10; %20 &nbsp; &#41;) ends a match in the fold
  // where the text as written goes on: the reader's renderer keeps one address there. So a zone that ends at or just
  // after such a character runs on to the end of that token as written. next[i]: the first break at or after i.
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

// Markdown writers (Google Docs' export, some models) escape it: \[PERSON\_1\]. The first backslash goes only with the last
// one: in C:\Users\[PERSON_1]\ it belongs to the path.
const ANY_FORM = /(?:\\(?=\[[A-Za-z_\\ -]+\d+\\\]))?\[?\b([A-Za-z](?:[A-Za-z_]|\\_)*?)(?:\\?_|[ -])(\d+)\b(?:\\?\])?/g;
const idOf = (type, n) => `${type.replace(/\\/g, '').toUpperCase()}_${n}`;
// address_1 and person-1 without brackets are a variable, a column, a file name: no model writes a placeholder so
const isCode = (m) => /^[a-z][A-Za-z_\\]*[_-]\d/.test(m);
// The answer as it will stand, for its links: a value comes without the placeholder's brackets, so "[PERSON_1]: will call"
// is no link definition, and "[x [PERSON_1]]: //host" becomes one. "[Note]: ask her" is none either: its address would be
// one plain word. Every offset holds. Before "(" the brackets stay: that is a link's text.
const PROSE = /\](?=:[ \t]+\p{L}+[,;.!?]?[ \t]+(?!\d))/gu;
const settled = (text, map) => text.replace(PROSE, '_').replace(ANY_FORM, (m, type, n, at, t) => {
  const v = map[idOf(type, n)];
  return v === undefined || /[[\]]/.test(v) || t[at + m.length] === '(' ? m : m.replace(/[[\]]/g, '0');
});

/**
 * Every placeholder in an answer, in order: where it stands (at), as written (as), its id, and the value to put there.
 * No value: the key has no such id, or it stands in a link (link: true), where the placeholder stays.
 * `before`: the raw text just before this piece, when an answer is restored as it streams, so a link opened in an
 * earlier piece still counts.
 */
export function findPlaceholders(text, keyObj, { links = false, before = '' } = {}) {
  const map = keyObj?.map ?? keyObj ?? {}, whole = links ? '' : settled(before + text, map);
  const inLink = inZones(links ? [] : linkZones(whole.slice(before.length), whole.slice(0, before.length)));
  return [...text.matchAll(ANY_FORM)].filter(([m]) => !isCode(m)).map((m) => {
    const id = idOf(m[1], m[2]), link = inLink(m.index);
    return { at: m.index, as: m[0], id, link, value: !link && Object.hasOwn(map, id) ? map[id] : undefined };
  });
}

export function restore(answer, keyObj, opts) {
  const text = String(answer);
  let out = '', at = 0;
  for (const p of findPlaceholders(text, keyObj, opts)) if (p.value !== undefined) { out += text.slice(at, p.at) + p.value; at = p.at + p.as.length; }
  return out + text.slice(at);
}

/** The ids an answer may use, as restore() reads them ([PERSON_1], Person 1): "Section 2" is one too, so ask the key. */
export const placeholders = (text) => [...String(text).matchAll(ANY_FORM)].filter(([m]) => !isCode(m)).map((m) => idOf(m[1], m[2]));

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
