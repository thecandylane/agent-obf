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

/** A matcher for a list of { word, type, entity? }. Returns find(f, spanOf) → spans. */
export function termMatcher(list, fold) {
  const map = new Map(); // key → the item
  let longest = 0;
  for (const item of list) {
    const k = keyOf(item.word, fold);
    if (k.length < 2) continue;
    if (!map.has(k)) map.set(k, item);
    longest = Math.max(longest, k.length);
  }
  const inner = [...map.keys()].filter((k) => k.length >= INNER_MIN);

  return function find(f, spanOf) {
    if (!map.size) return [];
    const ps = pieces(f);
    const out = [];
    const hit = (item, a, b) => {
      const [start, end] = spanOf(f, a, b);
      out.push({ start, end, type: item.type, category: item.category ?? 'terms', source: item.source ?? 'term', entity: item.entity, word: item.word });
    };
    for (let i = 0; i < ps.length; i++) {
      let run = '';
      for (let j = i; j < ps.length && run.length <= longest + 2; j++) {
        if (j > i && !/^[\s._'’&/-]{0,3}$/u.test(f.folded.slice(ps[j - 1].b, ps[j].a))) break; // words of one name sit close
        run += ps[j].w;
        // "Teche's" is teche + s; "Teches" ends in s; "Techeses" never happens, so one strip is enough
        const item = map.get(run) || (/s$/.test(run) && map.get(run.slice(0, -1))) || (/es$/.test(run) && map.get(run.slice(0, -2)));
        if (item) {
          const plural = j + 1 < ps.length && ps[j + 1].w === 's' && /^['’]$/.test(f.folded.slice(ps[j].b, ps[j + 1].a));
          hit(item, ps[i].a, plural ? ps[j + 1].b : ps[j].b);
        }
      }
    }
    // glued inside a longer run of letters and digits: techeconsulting.example, MyTecheReport
    if (inner.length) {
      for (const m of f.folded.matchAll(/[\p{L}\p{N}]+/gu)) {
        const low = m[0].toLowerCase();
        for (const k of inner) {
          for (let at = low.indexOf(k); at !== -1; at = low.indexOf(k, at + 1)) hit(map.get(k), m.index + at, m.index + at + k.length);
        }
      }
    }
    return out;
  };
}

/** The user's word list from text: one a line, `# comment`, and an optional type after `=` ("Teche Consulting = ORG"). */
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
