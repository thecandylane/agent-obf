// Values in structured text, typed by the heading or label above or before them: Markdown, CSV and tab tables, tables set
// with spaces, JSON keys and XML tags. "| Name | DOB |" marks every cell under it, "Name,Maria" the one beside it;
// {"customer_id": "BOS-5679"} and <fpml:name>…</fpml:name> mark their values. A spreadsheet's figures stay: only the cells
// that a heading or a label names as identifying are replaced.
import { fieldOf, isAnswer, isBlank, isRole, maybePerson, namesOne } from './patterns.js';
import { isGenericWord, isJobWord, isNamePart } from './names.js';
import { columnGaps, withTabs } from './fold.js';

const WORDY = new Set(['PERSON', 'ORG', 'PLACE', 'HANDLE']);
const NUMBERED = new Set(['ID', 'ACCOUNT', 'PHONE', 'SSN', 'DOB', 'PASSPORT', 'LICENSE']);
const CODED = new Set(['ID', 'ACCOUNT']); // may be letters only: a client's id teche-marine
const isNamed = (field) => field.type === 'PERSON' || field.type === 'ORG';
// Words that head a column or a row and name no field. Some are surnames too: Fee, Price, Page
const HEADS = new Set(`action actions actual age allocation arrears balance budget capacity change channel city code color colour comment cost costs country credit currency
  day days deadline debit decision delta departure discount distance duration end engagement expense expenses fee fees file floor forecast frequency function gender grade gross height
  hour hours impact income industry interest item items job jurisdiction key kind language likelihood limit limits link location margin matter method milestone minutes mode model month months net
  notional office opened outcome page pages paid payment payments percent phase position practice premium price prices priority profit progress purpose qty quantity quarter rank rate
  rates ratio reason ref relation relationship remaining rent result results revenue risk role room salary score sector segment severity sex share shares site size source spend stage start step
  subtotal target task tax taxes temperature term tier time topic turnover units variance vat version volume wage wages week weeks weight year years`.split(/\s+/));
// the lower-case words of a name: Bank of the West
const SMALL = new Set('of the and for de del della la le van von der den di da do dos du y e et in on at to a an'.split(' '));
const TOTAL = /^(?:(?:sub|grand )?totals?|sum|average)(?: (?:due|amount|paid|fees?|hours|costs?|price|net|gross|incl\S*|excl\S*|tax|vat)\b.*)?:?$/i; // not Total Energies
const LEVEL = /^(?:low|medium|high|critical|minor|major|open|closed|new|good|fair|poor|red|amber|yellow|green)$/i;
const MONTH = '(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)[a-z]*';
const PERIOD = new RegExp(String.raw`^(?:(?:(?:FY|CY|H[12]|Q[1-4]|${MONTH})\.?[ '’-]*)+(?:(?:19|20)?\d\d)?|(?:19|20)\d\d(?:[-–/](?:(?:19|20)?\d\d))?)$`, 'i');
const TYPE_NAME = /^(?:string|text|number|integer|int|float|double|boolean|bool|object|array|list|date|uuid|enum|any|char|varchar|optional|required)$/; // a schema's
/** Whether a cell holds a sentence (Hello, this is the support team), not a name, however long. */
const isSentence = (v) => { const ws = v.split(/\s+/); return ws.length > 4 && /^\p{Lu}/u.test(v) && ws.filter((w) => /^\p{Ll}/u.test(w) && !SMALL.has(w)).length > 1; };
const DATED = new RegExp(String.raw`\d[ .,-]*${MONTH}|${MONTH}[ .,-]*\d`, 'gi');
const capitals = (v) => (v.replace(DATED, ' ').match(/(?<!\p{L})\p{Lu}[\p{L}'’]*\p{Ll}[\p{L}'’]*/gu) ?? []).join(' ');
/** What of a value can be a name. In a phrase only its capitalized words: "Boone on 3 March", but "Q3 share", "PF-ADC-1 placement". */
const nameIn = (v) => (v.split(/\s+/).some((w) => /^\P{L}*\p{Ll}{2}/u.test(w) && !SMALL.has(w)) ? capitals(v) : v);
/** Whether every word of a value is on the lists of names. Many labels and headings are surnames too: Banks, Case, Judge Page. */
const isListed = (v) => { const ws = v.toLowerCase().split(/[^\p{L}'’]+/u).filter(Boolean); return ws.length > 0 && ws.every(isNamePart); };
/** How long the name is that opens a cell: Teche Marine of "Teche Marine / Lease", Kluxt, Zorvane of "Kluxt, Zorvane (Director)". */
const opening = (v) => {
  const cut = v.search(/[,;:(/]|\s[-–—]\s/);
  if (cut < 0) return v.length;
  const given = /\s/.test(v.slice(0, cut)) ? null : /^,[ \t]*(\p{Lu}\p{Ll}[\p{L}'’-]*)(?=[ \t]*(?:[,;(/]|$))/u.exec(v.slice(cut, cut + 60));
  return given && maybePerson(given[1]) ? cut + given[0].length : v.slice(0, cut).trimEnd().length;
};
/** Whether what follows a comma is no part of the name before it: ", Vice President", ", 150 Second Street". */
const isMore = (v) => /^\d/.test(v) || (!v.includes('(') && v.split(/,\s*/).every((p) => !maybePerson(p) || isJobWord(p.split(/\s+/).at(-1))));
const FIRM = /(?:^|\s)(?:LL[CP]|PLLC|L\.?P|P\.?C|Inc|Ltd|GmbH|Associates|Partners|Group|Company|Co|Firm|Offices?|Solicitors|Attorneys)\.?$/;
/**
 * The values of a cell that names more than one, as [from, to): the people of "Camille Dubois, Senior Manager; Jonathan
 * Reyes", the clients of "Heron Quay LLC / Teche Marine LLC". Not of "Dubois, Camille" or "Dorsey, Hale and Baker LLP".
 */
const several = (v, person) => {
  const out = [], put = (a, b) => { if (v.slice(a, b).trim()) out.push([a, b]); };
  let from = 0;
  if (!person || !FIRM.test(v)) for (const m of v.matchAll(person ? /;|(?<=\s)\/(?=\s)|(?<=\p{L}{3})\/(?=\p{Lu}\p{L}{2})|\s(?:and|&|with|[–—-])\s|\s\(|\)|,\s/gu : /;|(?<=\s)\/(?=\s)/g)) {
    if (m[0][0] === ',' && !/\S\s+\S/.test(v.slice(from, m.index))) continue; // Dubois, Camille
    put(from, m.index);
    from = m.index + m[0].length;
  }
  put(from, v.length);
  return out;
};

/** Whether what stands beside a name in its cell may be one more, not what the person does: "Sales Manager", "Esq." */
const isAnother = (v) => isListed(v) || (!/^(?:Esq|[JS]r|I{2,3}|IV)\.?$/i.test(v) && (/^\P{L}*\p{Lu}/u.test(v) || v.split(/\s+/).length < 4)
  && !isMore(v.replace(/(?<!\p{L})\p{Ll}/gu, (c) => c.toUpperCase())));

/** Whether a value can belong to a label. One that is less sure (`by`) takes only values that look like its kind. */
function fits(field, v) {
  if (isBlank(v) || !/[\p{L}\p{N}]/u.test(v) || TOTAL.test(v)) return false;
  const { type, by } = field;
  if (NUMBERED.has(type)) {
    const code = /\d|^\P{Ll}*\p{Lu}{2}\P{Ll}*$/u.test(v);
    if (!by) return code || (CODED.has(type) && (!/\s/.test(v) || maybePerson(v)));
    // not the Cash of a ledger's "Account" column, nor "Reference file | PDF/X-4 beside every master", "4,200", "Ref | 7.2(a)"
    return code && !/(?:\s\S+){4}|[$€£¥%]|^\(?-?\d{1,3}(?:,\d{3})+(?:\.\d+)?\)?$/.test(v) && (by !== 'bare' || /\d{3}|(?:\d\D*){4}/.test(v)) && (type !== 'PHONE' || /(?:\d\D*){7}/.test(v));
  }
  if (isNamed(field)) {
    // a client's number may stand in a column of clients, but a row's figures are none: Customers | 12k | 14k
    if (!/\p{L}{2}|^\d\p{Lu}$/u.test(v)) return !by && !field.row && /^[\w-]*\d{4}[\w-]*$/.test(v) && !PERIOD.test(v);
    const listed = isListed(v);
    if (TYPE_NAME.test(v) || (!listed && (isRole(v) || isAnswer(v)))) return false;
    // not "Prepared by | Executive Management", "Client satisfaction | High"
    if (by) return /^\p{Lu}(?!\p{Lu}{1,3}$)/u.test(v) && !isAnswer(v) && !(by === 'loose' && LEVEL.test(v)) && (maybePerson(nameIn(v)) || (by === 'person' && listed));
    if (/^\p{Lu}{2,6}(?:\s\p{Ll}+)+$/u.test(v) && !maybePerson(v.replace(/^\S+/, ''))) return false; // HCMS help desk
    return listed || namesOne(v) || (type === 'ORG' && /\S\s+\S/.test(v) && !fieldOf(v));
  }
  if (type === 'EMAIL' || type === 'URL') return /[@.]|\b(?:at|dot)\b/i.test(v) || (!by && !/\s/.test(v)); // not "(portal ticket)"
  if (!by) return !WORDY.has(type) || !isAnswer(v);
  if (type === 'HANDLE') return !/\s/.test(v);
  if (type === 'PLACE' || (type === 'ADDRESS' && !/\d/.test(v))) return /^\p{Lu}/u.test(v) && maybePerson(v);
  return /[\d_]|\p{Ll}\p{Lu}/u.test(v);
}

/** The trimmed part of a cell, without quotes or Markdown emphasis: [a, b) or null when empty. */
function core(text, c) {
  let a = c.a, b = c.b;
  while (a < b && /[\s"'*_`]/.test(text[a])) a++;
  while (b > a && /[\s"'*_`]/.test(text[b - 1])) b--;
  return b > a ? [a, b] : null;
}
const has = (c) => /[\p{L}\p{N}]/u.test(c?.text ?? '');
const filled = (r) => r.filter(has);
const strictly = (l) => l && { by: 'row', ...l, strict: true };
const byIndex = (r, c, i) => r[i];

/**
 * Tells a table's headings and labels from its values. A cell is { text }. One reader serves one text: it remembers the
 * cells it has looked up, which are the client's.
 */
export function tableReader() {
  const seen = new Map();
  /** The field a cell names, if it is a label. "Name: Maria" is none. */
  const label = (c) => {
    if (!c) return null;
    if (!seen.has(c.text)) seen.set(c.text, /\p{L}/u.test(c.text) && !/:\s+\S/.test(c.text) ? fieldOf(c.text) : null);
    return seen.get(c.text);
  };
  const sure = (c) => { const l = label(c); return l && !(l.by === 'loose' && WORDY.has(l.type)) ? l : null; };
  const isJob = (l) => l.by === 'job' || l.by === 'person'; // it also stands beside a name: Maria Boone | Director
  const strong = (c) => { const l = sure(c); return !!l && !isJob(l); };
  const beside = (r) => r.some((c, i) => i && strong(c) && strong(r[i - 1]));
  /** Whether a cell reads as a heading or a row's label: Fee, Date opened. */
  const wordy = (c) => {
    if (!has(c)) return false;
    const l = label(c);
    if (l && l.by !== 'loose') return true;
    const t = c.text.replace(/[*_`"']/g, '').trim();
    if (/\d/.test(t) || !/\p{L}/u.test(t) || (isBlank(t) && !/^(?:value|details?|information)$/i.test(t))) return false;
    return t.toLowerCase().split(/[^\p{L}'’]+/u).every((w) => !w || SMALL.has(w) || HEADS.has(w) || isGenericWord(w)) || (!!l && !maybePerson(t));
  };
  /** Whether a cell looks like what a label heads: a name, a number. Not a period: 2024, Q1. */
  const valued = (c) => {
    const l = label(c), t = c.text.trim();
    if (!has(c) || (l && l.by !== 'loose')) return false;
    return /\d/.test(t) ? !PERIOD.test(t) : !wordy(c) && !/^\p{Lu}{2,4}$/u.test(t) && maybePerson(t);
  };
  const bears = (l, c) => valued(c) && fits(l, c.text.trim());
  /** Whether a cell is a name under a heading for names, though it may be a label too: Banks or Guardian under Client. */
  const named = (h, c) => { const l = sure(h); return !!l && isNamed(l) && (isListed(c.text) || (!l.by && l.type === 'ORG' && !isRole(c.text) && !!label(c) && isJob(label(c)))); };

  /** What the first row with a label is: a heading, a row of labels and their values, both, or neither. */
  const first = (rows, k, under) => {
    const r = rows[k], full = filled(r), last = full.at(-1);
    const paired = (row, i) => !!row[i + 1] && !!label(row[i]) && bears(strictly(label(row[i])), row[i + 1]);
    const pair = r.some((c, i) => paired(r, i));
    if (r.some((c, i) => paired(r, i) && label(c).type === 'PLACE')) return 'row'; // City | Denver heads no column
    if (beside(r) && !pair && !isListed(last.text)) return 'head';
    // a sheet of labels, its first value a label too: Client | Street over Lawyer | Stone
    const below = rows.slice(k + 1, k + 31).map(filled).filter((x) => x.length);
    if (full.length === 2 && sure(full[0]) && below.every((x) => x.length < 3 && wordy(x[0])) && below.some((x) => paired(x, 0))) return 'row';
    // what stands under its labels, as far as the next heading: values, or more labels
    let n = 0, v = 0, w = 0, either = 0;
    for (let j = k + 1, left = 30; j < rows.length && left; j++) {
      const next = filled(rows[j]);
      if (!next.length) continue;
      if (next.length > 1 && beside(rows[j]) && next.every(wordy)) break;
      left--;
      rows[j].forEach((c, i) => {
        const h = has(c) && under(r, c, i), l = h && label(h);
        if (!l || (isJob(l) && h !== full[0] && wordy(next[0]))) return;
        n++;
        if (!wordy(c)) v += bears(l, c);
        else if (!named(h, c)) w++;
        // Banks | Active is no label and its value, Banks | Stone may be
        else if (label(c) && has(rows[j][i + 1]) && !sure(rows[j][i + 1]) && !fits(strictly(label(c)), rows[j][i + 1].text.trim())) v++;
        else either++;
      });
    }
    if (pair && v * 2 <= n) return 'row';
    // Track | Length | Owner | Key moments is a heading, Client | Stone may be both
    if (pair) return full.length > 2 && !full.every((c, i) => i % 2 || wordy(c)) || full.filter(strong).length > 1 && r.some((c, i) => strong(c) && !paired(r, i)) ? 'head' : 'both';
    if (v && (v > w || (v === w && !valued(full[0])))) return 'head';
    if (valued(full[0]) || !full.some(sure)) return ''; // Maria Boone | Director | Sales; Client satisfaction | 95%
    return w > v || !n || !full.every(wordy) ? 'row' : either ? 'both' : 'head';
  };

  /**
   * What each row is: 'head' (a heading), 'row' (it opens with a label), 'both' or '' (values, titles). under(row, cell, i)
   * is the cell of a row above that a cell stands under.
   */
  const kinds = (rows, under = byIndex) => {
    let head = null, started = false, n = 0, gap = false;
    return rows.map((r, k) => {
      const full = filled(r);
      if (!full.length) { gap = true; return ''; }
      const crossed = gap;
      gap = false;
      n++;
      let kind = '';
      if (!started && n <= 5 && full.some(label)) kind = first(rows, k, under);
      else {
        const next = rows.slice(k + 1, k + 4).find((x) => filled(x).length) ?? [], open = filled(next)[0];
        // not where a client is called Case: Case | Active
        const names = crossed || !head ? [] : r.filter((c, i) => has(c) && named(under(head, c, i), c));
        const plain = !names.length || full.some((c) => strong(c) && !names.includes(c)), all = plain && full.length > 1 && full.every(wordy);
        const below = (test) => next.some((c, i) => has(c) && test(under(r, c, i), c));
        if (all && (beside(r) || (crossed && head) || below((h, c) => sure(h) && !wordy(c) && (h === full[0] || !wordy(open))))) kind = 'head';
        else if (plain && beside(r) && !full.some((c) => /\d/.test(c.text)) && below((h, c) => strong(h) && bears(label(h), c)) && !r.some((c, i) => i && strong(r[i - 1]) && bears(label(r[i - 1]), c))) kind = 'head';
        else if (sure(full[0]) || (!head && (wordy(full[0]) || r.some((c, i) => i && strong(r[i - 1]) && bears(strictly(label(r[i - 1])), c))))) kind = 'row';
      }
      if (kind) started ||= full.some(label);
      if (kind === 'head' || kind === 'both') head = r;
      return kind;
    });
  };
  return { label, sure, strong, wordy, valued, named, kinds };
}

export function detectStructured(f, on, spanOf) {
  const out = [];
  const text = withTabs(f);
  const lines = [];
  for (let at = 0; at <= text.length;) {
    const end = text.indexOf('\n', at);
    const e = end === -1 ? text.length : end;
    lines.push({ s: text.slice(at, e), at });
    if (end === -1) break;
    at = end + 1;
  }
  const { label, sure, strong, wordy, valued, named, kinds } = tableReader();

  /** Marks a cell's value as a field, if it fits. Cells are { text, a, b } with offsets in the text. */
  const add = (field, c) => {
    const r = core(text, c);
    if (!r) return false;
    if (WORDY.has(field.type)) {
      // a label inside the cell is no part of the name: "Relationship lead: Priya Subramanian", "Hello, I am Remy Guidry"
      const m = /^(?:([^:]{2,40}):|.{0,40}\b(?:I am|I['’]m|[Mm]y name is|[Tt]his is))[ \t]+(?=\p{Lu})/u.exec(text.slice(...r));
      if (m) {
        const own = m[1] && fieldOf(m[1]);
        if (own && !isNamed(own)) return false; // "Phone: …" is read by its own rules
        r[0] += m[0].length;
        if (m[1] && !own) field = strictly(field); // Title: Director
      }
    }
    // an address in the cell is no part of a name: "Remy Guidry <remy@example.com>", "remy@example.com / 504-555-0142"
    let mail = isNamed(field) ? text.slice(...r).search(/[^\s<([]@/) : -1;
    if (mail >= 0) {
      for (mail += r[0]; mail > r[0] && /[^\s<([]/.test(text[mail - 1]);) mail--;
      while (mail > r[0] && /[\s<([;,/–—-]/.test(text[mail - 1])) mail--;
      if (mail === r[0]) return false;
      r[1] = mail;
    }
    if (field.type === 'PERSON') {
      // Issued by Boone; All Camelback representatives
      r[0] += /^(?:(?:\p{Lu}?\p{Ll}+\s){1,2}(?:by|through|via)|All|Each|Every|Any)\s+(?=\p{Lu})/u.exec(text.slice(...r))?.[0].length ?? 0;
      const more = /(?<=\p{Lu}\S{0,40})(?:\s\p{Ll}[\p{Ll}'’-]*)+$/u.exec(text.slice(...r))?.[0];
      if (more && more.trim().split(/\s/).every((w) => SMALL.has(w) || isGenericWord(w))) r[1] -= more.length;
    }
    const cell = text.slice(...r);
    // the name a sentence opens with: "Maria Boone will call them"
    const opens = field.type === 'PERSON' && isSentence(cell) && /^(?:\p{Lu}[\p{L}.'’-]*\s){1,3}\p{Lu}[\p{L}.'’-]*(?=\s\p{Ll})/u.exec(cell)?.[0];
    if (isNamed(field) && field.by !== 'first' && !c.part && (opens || !isSentence(cell))) {
      const own = several(cell, field.type === 'PERSON');
      if (own.length > 1) {
        let found = false; // beside a name a word is one more, whatever the heading says
        own.forEach(([a, b], i) => { if (!i || isAnother(cell.slice(a, b).trim())) found = add(found ? { ...field, by: undefined } : field, { ...c, a: r[0] + a, b: r[0] + b, part: true }) || found; });
        return found;
      }
    }
    // a name and more: "Teche Marine / Lease" under Client/Matter, "Teche Marine LLC, a Louisiana limited liability company"
    if (isNamed(field) && (field.by === 'first' || isSentence(cell))) {
      r[1] = r[0] + (opens ? opens.length : opening(cell));
      if (field.by === 'first') field = { ...field, by: field.strict && 'row' };
      else if (!maybePerson(capitals(text.slice(...r)))) return false; // what someone said
    } else if (isNamed(field)) {
      const m = /^([^,]*\S),\s+(.+)$/s.exec(cell);
      if (m && (field.type === 'ORG' ? /^\d/.test(m[2]) : /\s/.test(m[1]) && isMore(m[2]))) r[1] = r[0] + m[1].length;
    }
    if (!fits(field, text.slice(...r))) return false;
    const [start, end] = spanOf(f, ...r);
    out.push({ start, end, type: field.type, category: field.category, source: 'column' });
    return true;
  };

  /**
   * Types the cells of a table's rows. A cell is what the label beside it says, or the heading above it. under(row, cell, i)
   * is the cell of a row above that a cell stands under. The lines may be no table: a lone row, prose with commas or pipes.
   */
  const read = (rows, { under = byIndex, lone = false, prose = false, piped = false } = {}) => {
    if (rows.length < 2 && !lone) return;
    let head = null, both = false, prev = null, took = new Map();
    kinds(rows, under).forEach((kind, k) => {
      const r = rows[k], full = filled(r);
      if (!full.length) return;
      // in prose with commas only what is plainly a heading: not "Client, we met yesterday."
      if (prose && !(kind === 'head' && full.filter(strong).length > (full.every(wordy) ? 0 : 1) && r.every((c) => !/\.\s*$|(?:\S\s+){4}/.test(c.text.trim())))) kind = '';
      if (kind === 'head' || kind === 'both') [head, both] = [r, kind === 'both'];
      if (kind === 'head') { prev = null; return; }
      const more = prev && (!has(r[0]) || under(prev, r[0], 0) !== prev[0]); // the row above goes on
      const opens = kind && !more, now = new Map();
      let row = null, at = -2;
      r.forEach((c, i) => {
        if (!has(c)) return;
        const next = at === i - 1; // right after a label: its value
        const over = head && r !== head ? under(head, c, i) : null, above = label(over);
        // a label: what stands right after one is its value, and what looks like a value under a heading is one
        const heads = opens && (next ? strong(c) && !(c === full.at(-1) && isListed(c.text)) : wordy(c) || (c === full[0] && !(head && valued(c))));
        // a name that is a label too may be either: it goes, and what stands beside it is read as its value
        const name = !piped && named(over, c);
        if (heads) [row, at] = [label(c), i];
        if (heads && !name) return;
        const was = more && took.get(under(prev, c, i)), beside = row && { ...row, row: true };
        // a comma left without quotes shifts the cells after it
        const extra = under === byIndex && head && r.length > head.length ? r.length - head.length : 0;
        // between bare pipes, which prose may hold too, only a number is taken for its heading
        const column = (l) => (piped && (WORDY.has(l?.type) || !/\d/.test(c.text)) ? null : l);
        const tests = [
          next && ((head && !(r === head && isListed(c.text))) || piped || !sure(full[0]) ? strictly(beside) : beside),
          strictly(was),
          column(!name && (both || extra || c.alone || (next && !row)) ? strictly(above) : above),
          extra && i >= extra && column(strictly(label(head[i - extra]))),
          !next && !heads && row?.by !== 'loose' && strictly(beside)]
          .filter(Boolean).sort((x, y) => isNamed(x) - isNamed(y));
        for (const field of tests) {
          if (!on[field.category]) return;
          if (rows.length < 2 && wordy(c)) continue; // a heading with nothing below: | Client | Matter |
          // each line of a cell is a value of its own
          let done = false;
          for (let a = c.a, first = true; a <= c.b; first = false) {
            const e = text.indexOf('\n', a), b = e === -1 || e > c.b ? c.b : e;
            if (add(first ? field : strictly(field), { a, b })) done = true;
            a = b + 1;
          }
          if (done) { now.set(c, field); break; }
        }
      });
      [prev, took] = [r, now];
    });
  };

  /**
   * The record that starts on line i, split on sep, and the line after it. A cell in quotes may hold the separator and line
   * breaks; a quote that nothing closes is a character like any other.
   */
  const record = (i, sep) => {
    const cells = [], open = new RegExp(String.raw`[^\S\n${sep}]*"`, 'y'), close = new RegExp(String.raw`[^\S\n${sep}]*(?=[${sep}\n]|$)`, 'y');
    let a = lines[i].at, end = a + lines[i].s.length, j = i;
    for (;;) {
      let b = -1;
      open.lastIndex = a;
      if (sep !== '|' && open.test(text)) {
        let q = text.indexOf('"', open.lastIndex);
        while (q !== -1 && q - a < 5000 && text[q + 1] === '"') q = text.indexOf('"', q + 2);
        close.lastIndex = q + 1;
        if (q !== -1 && q - a < 5000 && close.test(text)) b = close.lastIndex;
      }
      while (b > end) { j++; end = lines[j].at + lines[j].s.length; }
      if (b === -1) { do b = text.indexOf(sep, b + 1 || a); while (sep === '|' && b > a && text[b - 1] === '\\'); if (b === -1 || b > end) b = end; }
      const gone = sep === '|' && text.slice(a, b).match(/^(\s*\[deleted: )(.*)\]\s*$/); // as docs.js writes a tracked deletion
      cells.push(gone ? { text: gone[2], a: a + gone[1].length, b: a + gone[1].length + gone[2].length } : { text: text.slice(a, b), a, b });
      if (b >= end) return { cells, next: j + 1 };
      a = b + 1;
    }
  };
  const pipes = (i) => { const { cells } = record(i, '|'); if (/^\s*$/.test(cells[0].text)) cells.shift(); if (cells.length && /^\s*$/.test(cells.at(-1).text)) cells.pop(); return cells; };
  const BAR = /^\s*(?:\||\+[-=]{2})/, RULE = /^[\s|:+=-]+$/; // a line of a table with outer pipes; the line of dashes under a heading
  const tight = (cells) => !cells.some((c) => /^\s/.test(c.text));

  // tables whose cells a separator parts
  for (let i = 0; i < lines.length;) {
    const l = lines[i].s;
    if (BAR.test(l)) {
      const rows = [];
      let j = i;
      for (; j < lines.length && BAR.test(lines[j].s); j++) if (!RULE.test(lines[j].s)) rows.push(pipes(j));
      read(rows, { lone: true });
      i = j;
      continue;
    }
    const mark = /^--- Sheet: .* ---$/.test(l); // a spreadsheet, as docs.js writes it
    if (mark) {
      const rows = [];
      let j = i + 1;
      while (j < lines.length && !/^--- .* ---$/.test(lines[j].s)) { const { cells, next } = record(j, ','); rows.push(cells); j = next; }
      read(rows, { lone: true });
      i = j;
      continue;
    }
    const semis = l.split(';').length, commas = l.split(',').length;
    const sep = l.includes('|') ? '|' : l.includes('\t') ? '\t' : semis > 1 && semis >= commas ? ';' : commas > 1 ? ',' : null;
    if (!sep) { i++; continue; }
    const start = record(i, sep), n = start.cells.length, rows = [start.cells], close = tight(start.cells);
    if (/[,;]/.test(sep) && n === 2 && !has(start.cells[1]) && !sure(start.cells[0])) { i = start.next; continue; } // Dear Maria,
    let j = start.next, labels = start.cells.some(sure);
    if (sep === '|') {
      // a Markdown table may leave out the outer pipes ("Name | Employee ID | Role"); without the row of dashes such a line
      // could also be prose with pipes in it, so only numbers are taken from it, and only cells that hold a digit, unless
      // three lines or more have the same cells under a heading that says what they hold
      const ruled = /^[\s:-]*-[\s:-]*[|+][\s|:+-]*$/.test(lines[j]?.s ?? '');
      for (; j < lines.length && lines[j].s.includes('|') && !BAR.test(lines[j].s); j++) {
        const { cells } = record(j, '|');
        if (cells.length > n) break;
        if (!RULE.test(lines[j].s)) rows.push(cells);
      }
      const known = start.cells.filter(strong).length, even = rows.length > 2 && rows.every((r) => r.length === n) && !start.cells.some((c) => /\d|(?:\s\S+){4}/.test(c.text));
      read(rows, { piped: !ruled && known < (even ? 1 : 2) && rows.filter((r) => sure(r[0])).length < 2 });
      i = j;
      continue;
    }
    for (let blank = false; j < lines.length;) {
      const s = lines[j].s;
      if (!s.trim() && !(sep === '\t' && s)) {
        // one empty line may part a table: the next then has the same look
        if (blank || !close || !lines[j + 1]?.s.includes(sep)) break;
        blank = true;
        rows.push([]);
        j++;
        continue;
      }
      if (!s.includes(sep)) {
        // the last cells of a row may be left out, but a line of text ends the table
        if (sep === '\t' || blank || !close || /[|\t;,]/.test(s) || /(?:\S\s+){6}|[.:!?]\s*$/.test(s)) break;
        rows.push([{ text: s, a: lines[j].at, b: lines[j].at + s.length, alone: true }]);
        j++;
        continue;
      }
      const { cells, next } = record(j, sep);
      if (cells.length > n && (!labels || cells.filter(strong).length > 1)) break; // a title stood above the table
      if (blank && (cells.length > n || !tight(cells))) break;
      labels ||= cells.some(sure);
      blank = false;
      rows.push(cells);
      j = next;
    }
    while (rows.length > 1 && !rows.at(-1).length) rows.pop();
    read(rows, { lone: sep === '\t', prose: sep !== '\t' && !close });
    i = j;
  }

  // tables set with spaces, as the text of a PDF has them: a cell belongs to the heading it stands under
  const gaps = [...columnGaps(f)].filter(([a, b]) => !text.slice(a, b).includes('\t'));
  for (let i = 0, g = 0, rows = [], empty = 0; gaps.length && i <= lines.length; i++) {
    const line = lines[i] ?? { s: '', at: Infinity };
    const row = [];
    let a = /[|\t]/.test(line.s) ? -1 : line.s.search(/\S/); // read above
    if (a > -1) {
      for (; g < gaps.length && gaps[g][0] < line.at + line.s.length; g++) { row.push([a, gaps[g][0] - line.at]); a = gaps[g][1] - line.at; }
      row.push([a, line.s.trimEnd().length]);
    }
    // a blank line may part two rows, and a cell may go on below ("12 Main Street," / "Suite 4"), set in from the left
    if (row.length > 1 || (rows.length && row.length && row[0][0] >= 3)) rows.push(row.map(([x, y]) => ({ text: line.s.slice(x, y), a: line.at + x, b: line.at + y, x, y })));
    else if (row.length || ++empty > 1 || !lines[i]) {
      read(rows, { under: (r, c) => {
        const over = (h) => Math.min(h.y, c.y) - Math.max(h.x, c.x);
        const best = r.reduce((x, h) => (over(h) > over(x) ? h : x));
        return over(best) > 0 ? best : null;
      } });
      rows = [];
    }
    if (row.length) empty = 0;
  }

  // JSON (and JSON-like) keys: "key": "value"
  for (const m of text.matchAll(/["']([^"'\n]{1,60})["']\s*:\s*["']([^"'\n]{1,300})["']/dg)) {
    const field = fieldOf(m[1]);
    if (!field || !on[field.category] || !fits(field, m[2])) continue;
    const [start, end] = spanOf(f, m.indices[2][0], m.indices[2][1]);
    out.push({ start, end, type: field.type, category: field.category, source: 'key' });
  }
  // XML elements: <ns:tag attr="…">value</ns:tag>
  // attributes stop at the next < and run 2,000 characters at most: "<a <a <a ..." on one line was quadratic
  for (const m of text.matchAll(/<([\w:.-]{1,60})(?:\s[^<>\n]{0,2000})?>([^<\n]{1,300})<\/\1>/dg)) {
    const field = fieldOf(m[1]);
    if (!field || !on[field.category] || !fits(field, m[2])) continue;
    const [start, end] = spanOf(f, m.indices[2][0], m.indices[2][1]);
    out.push({ start, end, type: field.type, category: field.category, source: 'key' });
  }
  return out;
}

/**
 * Speakers in a meeting transcript (WebVTT or SRT, as Teams, Zoom and Meet export them): the name in a WebVTT voice
 * tag (<v Maria Thibodeaux>) and the "Name:" that starts a caption line. A speaker label is as strong as the word
 * list: every mention of that name in the transcript is replaced.
 */
export function transcriptSpeakers(text) {
  if (!/^WEBVTT|\d{2}:\d{2}[.,]\d{3} --> \d/m.test(text)) return [];
  const names = new Set();
  for (const m of text.matchAll(/<v(?:\.[\w.-]+)?\s+([^>\n]{2,60})>/g)) names.add(m[1].trim());
  for (const m of text.matchAll(/^[\d:.,]+ --> [\d:.,]+[^\n]*\n(\p{L}[\p{L}.'’ -]{1,40}?):[ \t]/gmu)) names.add(m[1].trim());
  return [...names].filter((n) => /\p{L}{2}/u.test(n) && !/^(?:speaker|unknown|guest|note|nota|host)(?:\s*\d+)?$/i.test(n));
}
