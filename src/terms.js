// The user's own words (client, project, product and people names) found wherever they appear, as ref-radar's privacy
// filter finds its private words (src/privacy.ts, rounds 2 and 3), but with offsets, so they can be replaced: inside
// identifiers (TecheClient), with or without separators (Teche-Consulting, "teche consulting"), as a plural or
// possessive, through invisible characters and look-alike letters, and, for words of 5 or more characters, glued
// inside a longer run (techeconsulting.example, mytechereport).

const INNER_MIN = 5;

/**
 * The fold's pieces: lower case runs of letters or digits, split where case changes inside a word (TecheClient) and
 * between letters and digits (v2teche), each with its [a, b) in the fold.
 */
export function pieces(f) {
  const out = [];
  for (const m of f.folded.matchAll(/[\p{L}\p{N}]+/gu)) {
    const w = m[0];
    let s = 0;
    for (let k = 1; k <= w.length; k++) {
      const p = w[k - 1];
      const c = w[k];
      const cut = k === w.length
        || (/\p{Ll}/u.test(p) && /\p{Lu}/u.test(c))
        || (/\p{Lu}/u.test(p) && /\p{Lu}/u.test(c) && /\p{Ll}/u.test(w[k + 1] ?? ''))
        || (/\p{L}/u.test(p) && /\p{N}/u.test(c)) || (/\p{N}/u.test(p) && /\p{L}/u.test(c));
      if (cut) {
        out.push({ w: w.slice(s, k).toLowerCase(), a: m.index + s, b: m.index + k });
        s = k;
      }
    }
  }
  return out;
}

/** A word's key: its pieces joined, as pieces() would fold it. */
const keyOf = (s, fold) => pieces(fold(s)).map((p) => p.w).join('');

/**
 * A matcher for a list of { word, type, entity?, anySep? }. Returns find(f, spanOf) → spans. `anySep`: the words of a
 * term may have any three characters but letters and digits between them (a comma in a CSV row: maria,thibodeaux), for
 * values already found (all of them, or one item: a reviewer's decision, "Suite #400"); a word list keeps the usual
 * separators.
 */
export function termMatcher(list, fold, { anySep = false } = {}) {
  const loose = /^[^\p{L}\p{N}]{0,3}$/u, strict = /^[\s._'’&/-]{0,3}$/u;
  let gap = anySep ? loose : strict;
  const map = new Map(); // key → the item
  let longest = 0;
  // the lengths the glued search tries at each position: a Map lookup per (position, length), not a scan per term,
  // so thousands of terms (a long document's names) stay cheap
  const innerSet = new Set();
  let innerLengths = [];
  // more words, as if they had been at the end of the list: a session's matcher grows with it instead of being built again
  const add = (more) => {
    for (const item of more) {
      if (item.anySep) gap = loose;
      const k = keyOf(item.word, fold);
      if (k.length < 2) continue;
      if (!map.has(k) || (item.anySep && !map.get(k).anySep)) map.set(k, item);
      longest = Math.max(longest, k.length);
      if (k.length >= INNER_MIN && !innerSet.has(k)) {
        innerSet.add(k);
        if (!innerLengths.includes(k.length)) innerLengths = [...innerLengths, k.length].sort((a, b) => a - b);
      }
    }
  };
  add(list);

  function find(f, spanOf) {
    if (!map.size) return [];
    const ps = pieces(f);
    const out = [];
    const hit = (item, a, b) => {
      const [start, end] = spanOf(f, a, b);
      out.push({ start, end, type: item.type, category: item.category ?? 'terms', source: item.source ?? 'term', entity: item.entity, word: item.word });
    };
    for (let i = 0; i < ps.length; i++) {
      let run = '', usual = true; // usual: only the usual separators so far
      for (let j = i; j < ps.length && run.length <= longest + 2; j++) {
        if (j > i) { // words of one name sit close
          const g = f.folded.slice(ps[j - 1].b, ps[j].a);
          if (!gap.test(g)) break;
          if (usual && !anySep && !strict.test(g)) usual = false;
        }
        run += ps[j].w;
        // "Teche's" is teche + s; "Teches" ends in s; "Techeses" never happens, so one strip is enough
        // an "s" written apart is a possessive only after an apostrophe: "Goldberg / S. Halloran" is not "Goldbergs"
        const apart = j > i && ps[j].w.length <= 2 && !/^['’]$/.test(f.folded.slice(ps[j - 1].b, ps[j].a));
        const item = map.get(run) || (!apart && ((/s$/.test(run) && map.get(run.slice(0, -1))) || (/es$/.test(run) && map.get(run.slice(0, -2)))));
        if (item && (usual || item.anySep)) {
          const plural = j + 1 < ps.length && ps[j + 1].w === 's' && /^['’]$/.test(f.folded.slice(ps[j].b, ps[j + 1].a));
          hit(item, ps[i].a, plural ? ps[j + 1].b : ps[j].b);
        }
      }
    }
    // glued inside a longer run of letters and digits: techeconsulting.example, MyTecheReport
    if (innerSet.size) {
      for (const m of f.folded.matchAll(/[\p{L}\p{N}]+/gu)) {
        const low = m[0].toLowerCase();
        if (low.length < INNER_MIN) continue;
        for (let at = 0; at + INNER_MIN <= low.length; at++) {
          for (const n of innerLengths) {
            if (at + n > low.length) break;
            const k = low.slice(at, at + n);
            if (innerSet.has(k)) hit(map.get(k), m.index + at, m.index + at + n);
          }
        }
      }
    }
    return out;
  }
  return Object.assign(find, { add, has: (word) => map.has(keyOf(word, fold)) });
}

/** The user's word list from text: one a line, `# comment`, and an optional type after `=` ("Teche Consulting = ORG"). */
/** Does a config's one-line `terms` name a file ("terms.txt", "/etc/words"), not a word? A file that is not there must be said. */
export const namesFile = (t) => typeof t === 'string' && !/[\n=]/.test(t) && (/^(?:~|\.{1,2})?[\\/]/.test(t.trim()) || /\.(?:txt|text|csv|tsv|md|list|lst|docx|xlsx)$/i.test(t.trim()));

export function parseTermList(text) {
  const out = [];
  for (const raw of String(text ?? '').split(/\r\n?|\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, '').trim();
    if (!line) continue;
    const m = line.match(/^(.*?)\s*=\s*([A-Za-z_]{2,20})$/);
    const word = (m ? m[1] : line).trim();
    if (word.length >= 2 && word.length <= 200) out.push({ word, type: m ? m[2].toUpperCase() : 'PRIVATE' });
  }
  return out;
}
