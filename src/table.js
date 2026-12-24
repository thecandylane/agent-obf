// Table mode, for microdata (survey responses, payroll, claims) before it is shared or published.
//
//   direct identifiers  (name, email, phone, SSN, account, street address...) are dropped, or replaced by a
//                       stable pseudonymous id (R0001) when rows must stay linkable
//   quasi-identifiers   (age, birth date, ZIP, sex, occupation, county...) are coarsened step by step until every
//                       row shares its quasi-identifier values with at least k-1 other rows (k-anonymity); rows that
//                       still stand out are suppressed, up to a limit
//   free text           (notes, comments) with an identifier in any cell is scrubbed cell by cell: [PERSON], [PHONE]
//   everything else     (the analysis variables) is left exactly as it was
//
// The report says which columns went, how far each quasi-identifier was coarsened, the k reached, and how many
// rows and cells changed. k-anonymity limits re-identification by linking; it does not stop inference from the
// remaining values (a group of 5 who all have the same diagnosis), so read the report.
import { fieldOf, CATEGORIES } from './patterns.js';
import { scrub } from './engine.js';
import { csvField } from './docs.js';
import { parseTermList } from './terms.js';

/** RFC 4180 CSV: quoted fields, doubled quotes, newlines inside quotes. */
export function parseCsv(text, sep = ',') {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c; }
    else if (c === '"') q = true;
    else if (c === sep) { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows.filter((r) => r.length > 1 || r[0] !== '');
}
// cells a respondent wrote can start a formula: csvField writes them as text (=, +, -, @, tab, CR)
export const toCsv = (rows) => rows.map((r) => r.map((v) => csvField(String(v ?? ''))).join(',')).join('\n') + '\n';

const QUASI = /^(?:age|age at .*|dob|date of birth|birth ?date|birth ?year|year of birth|zip|zip ?code|postal ?code|postcode|sex|gender|race|ethnicity|occupation|job|job title|title|position|county|parish|city|town|state|marital(?: status)?|education|employer|industry|department|nationality|country of birth|religion)$/i;
const norm = (h) => String(h).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\-.]+/g, ' ').trim();

/** Generalization ladders: each returns the value at a level; the last level is '*'. */
function ladder(name, values) {
  const n = norm(name).toLowerCase();
  const nums = values.filter((v) => v !== '').map(Number);
  const numeric = nums.length && nums.every((x) => Number.isFinite(x));
  if (/^(?:dob|date of birth|birth ?date)$/.test(n)) {
    const year = (v) => (v.match(/\b(1[89]\d\d|20\d\d)\b/) ?? [])[1] ?? '';
    return [(v) => year(v), (v) => (year(v) ? `${Math.floor(+year(v) / 5) * 5}-${Math.floor(+year(v) / 5) * 5 + 4}` : ''), (v) => (year(v) ? `${Math.floor(+year(v) / 10) * 10}s` : ''), () => '*'];
  }
  if (/zip|postal|postcode/.test(n)) return [4, 3, 2].map((keep) => (v) => (v ? String(v).replace(/\D/g, '').slice(0, keep) + '*'.repeat(Math.max(0, 5 - keep)) : '')).concat(() => '*');
  if (numeric) return [5, 10, 20].map((w) => (v) => (v === '' ? '' : `${Math.floor(+v / w) * w}-${Math.floor(+v / w) * w + w - 1}`)).concat(() => '*');
  // categories: rare values pooled into "Other", then everything
  const count = new Map(); for (const v of values) count.set(v, (count.get(v) ?? 0) + 1);
  return [(v, k) => ((count.get(v) ?? 0) < k ? 'Other' : v), () => '*'];
}

/**
 * anonymizeTable(csv, { k, quasi, direct, keepIds, maxSuppress }) → { csv, report }
 *   quasi, direct: column names; found from the headers (and, for direct, from the values) when not given
 *   keepIds: replace direct identifier columns with a stable R0001-style id instead of dropping them
 *   maxSuppress: the largest share of rows that may be removed to reach k (default 0.05)
 *   terms: the user's own words (a word list's text), hidden in every column that goes out as written
 * The file may be separated by commas, semicolons (Excel in much of Europe) or tabs; what comes back has commas. A column
 * that is named and not there, or a file with one column, is an error: the k reported would not be about what was asked.
 */
export function anonymizeTable(csv, { k = 5, quasi, direct, keepIds = false, maxSuppress = 0.05, terms: words } = {}) {
  const width = (sep) => parseCsv(csv.slice(0, 65536), sep)[0]?.length ?? 0;
  const [header, ...rows] = parseCsv(csv, [';', '\t'].reduce((best, sep) => (width(sep) > width(best) ? sep : best), ','));
  if (!(header?.length > 1)) throw new Error('found one column only: a table is separated by commas, semicolons or tabs');
  const col = (name) => {
    const i = header.findIndex((h) => norm(h).toLowerCase() === norm(name).toLowerCase());
    if (i < 0) throw new Error(`no column is named "${name}"; the table has: ${header.join(', ')}`);
    return i;
  };
  const terms = typeof words === 'string' ? parseTermList(words) : words;
  const directCols = new Set((direct ?? []).map(col));
  const quasiCols = new Set((quasi ?? []).map(col));
  header.forEach((h, i) => {
    // a ZIP code, an age or a job title narrows who it is without naming anyone: quasi, never dropped as direct
    if (direct == null && !(quasi == null && QUASI.test(norm(h)))) {
      const f = fieldOf(h);
      const sample = rows.slice(0, 50).map((r) => r[i] ?? '').filter(Boolean);
      // a column is direct when its header says so, or when most of its values are found as identifying on their own
      const hits = sample.filter((v) => scrub(v, { terms }).spans.some((s) => s.end - s.start >= v.trim().length * 0.6 && !['DATE', 'AGE', 'PLACE'].includes(s.type))).length;
      if ((f && !['DATE', 'AGE'].includes(f.type) && f.category !== 'dates') || (sample.length && hits / sample.length > 0.5)) directCols.add(i);
    }
    if (quasi == null && !directCols.has(i) && QUASI.test(norm(h))) quasiCols.add(i);
  });
  for (const i of directCols) quasiCols.delete(i);
  // what is left goes out as written: a column with an identifier in any cell (a notes column that names someone
  // in a few rows) is scrubbed cell by cell instead, with typed markers and no key
  // ponytail: every kept cell goes through the engine once; sample it if huge tables get slow
  const found = (v) => scrub(v, { terms }).spans.some((s) => !['DATE', 'AGE', 'PLACE'].includes(s.type));
  const redact = (v, categories) => scrub(v, { terms, categories }).text.replace(/\[([A-Z][A-Z_]*?)_\d+\]/g, '[$1]');
  // a coarsened column is left as written where k rows share it, so the user's own words go first; nothing else in it does
  const none = Object.fromEntries(Object.keys(CATEGORIES).map((c) => [c, false]));
  if (terms?.length) for (const r of rows) for (const i of quasiCols) if (r[i]) r[i] = redact(r[i], none);
  const scrubCols = new Set(header.map((h, i) => i).filter((i) => !directCols.has(i) && !quasiCols.has(i) && rows.some((r) => r[i] && found(r[i]))));
  const Q = [...quasiCols];
  const ladders = Object.fromEntries(Q.map((i) => [i, ladder(header[i], rows.map((r) => r[i] ?? ''))]));
  const level = Object.fromEntries(Q.map((i) => [i, -1])); // -1: as written
  const valueAt = (r, i) => (level[i] < 0 ? r[i] ?? '' : ladders[i][level[i]](r[i] ?? '', k));
  const classes = () => { const m = new Map(); for (const r of rows) { const key = Q.map((i) => valueAt(r, i)).join('\u0001'); m.set(key, (m.get(key) ?? 0) + 1); } return m; };
  const violating = () => { const m = classes(); return rows.filter((r) => m.get(Q.map((i) => valueAt(r, i)).join('\u0001')) < k).length; };

  // coarsen greedily: each step raises the one column that leaves the fewest rows short of k
  let bad = violating();
  while (bad > rows.length * maxSuppress) {
    let best = null;
    for (const i of Q) {
      if (level[i] >= ladders[i].length - 1) continue;
      level[i]++;
      const v = violating();
      level[i]--;
      if (!best || v < best.v || (v === best.v && level[i] < level[best.i])) best = { i, v };
    }
    if (!best) break;
    level[best.i]++;
    bad = best.v;
  }
  const m = classes();
  const keep = rows.filter((r) => m.get(Q.map((i) => valueAt(r, i)).join('\u0001')) >= k);
  const ids = new Map();
  const outCols = header.map((h, i) => i).filter((i) => keepIds || !directCols.has(i));
  let cells = 0;
  const out = keep.map((r) => outCols.map((i) => {
    if (directCols.has(i)) { const v = r[i] ?? ''; if (!ids.has(v)) ids.set(v, `R${String(ids.size + 1).padStart(4, '0')}`); return ids.get(v); }
    if (quasiCols.has(i)) { const v = valueAt(r, i); if (v !== (r[i] ?? '')) cells++; return v; }
    if (scrubCols.has(i) && r[i]) { const v = redact(r[i]); if (v !== r[i]) cells++; return v; }
    return r[i] ?? '';
  }));
  const sizes = [...classes().values()].filter((n) => n >= k);
  return {
    // a header row that is really data (a CSV with no header) is checked the same way
    csv: toCsv([outCols.map((i) => (directCols.has(i) ? `${header[i]} (pseudonymous id)` : found(header[i]) ? redact(header[i]) : header[i])), ...out]),
    report: {
      k, achievedK: keep.length ? Math.min(...[...new Map(keep.map((r) => [Q.map((i) => valueAt(r, i)).join('\u0001'), 0])).keys()].map((key) => classes().get(key))) : 0,
      rows: rows.length, rowsSuppressed: rows.length - keep.length, cellsGeneralized: cells, equivalenceClasses: sizes.length,
      directColumns: [...directCols].map((i) => ({ column: header[i], action: keepIds ? 'replaced by a pseudonymous id' : 'dropped' })),
      quasiColumns: Q.map((i) => ({ column: header[i], level: level[i] < 0 ? 'as written' : `step ${level[i] + 1} of ${ladders[i].length}`, example: keep[0] ? valueAt(keep[0], i) : '' })),
      scrubbedColumns: [...scrubCols].map((i) => header[i]),
      keptAsIs: header.filter((h, i) => !directCols.has(i) && !quasiCols.has(i) && !scrubCols.has(i)),
      warning: 'k-anonymity stops linking a row to a person through these columns; it does not stop inference when everyone in a group shares a sensitive value.',
    },
  };
}
