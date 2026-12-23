// Is this answer the expected one? By rule, the same for both arms; no AI judges another.
const SMALL = /\b(?:the|a|an|mr|mrs|ms|dr|prof)\b/g;
const NUMBERS = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
const MONTHS = 'january february march april may june july august september october november december'.split(' ');
export const norm = (s) => String(s ?? '').normalize('NFKC').toLowerCase()
  .replace(/(\d),(?=\d{3})/g, '$1').replace(/(\d)\.0+(?!\d)/g, '$1').replace(/(^|[\s(])[-−–][$€£]?(?=\d)/g, '$1minus')
  .replace(/\b(\d{4})-(\d\d)-(\d\d)\b/g, (m, y, mo, d) => (MONTHS[mo - 1] ? `${+d} ${MONTHS[mo - 1]} ${y}` : m)) // 2026-03-30 is 30 March 2026
  .replace(/\s['‘“"]\p{L}+['’”"](?=\s\p{L})/gu, '') // Gregory 'Greg' Nakamura is Gregory Nakamura
  .replace(/\b[a-z]+\b/g, (w) => (NUMBERS.includes(w) ? NUMBERS.indexOf(w) : w))
  .replace(/(\p{L})([+-])(?![\p{L}\p{N}])/gu, (m, l, x) => l + (x === '+' ? 'plus' : 'minus')) // blood type A+ is not A-
  .replace(/['’]s\b/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').replace(SMALL, ' ').replace(/\s+/g, ' ').trim();

/** Right when it holds the expected answer, or is at least half of it, or is the same words in another order. */
export function right(answer, expected) {
  const a = norm(answer), e = norm(expected);
  if (!a || !e) return false;
  const na = a.split(' ').length, ne = e.split(' ').length;
  if (na > ne + 30) return false; // everything at once is not an answer
  return ` ${a} `.includes(` ${e} `) || (na * 2 >= ne && ` ${e} `.includes(` ${a} `)) || a.split(' ').sort().join() === e.split(' ').sort().join();
}

/** "1. Harlan Voss\n2) 4,200\n3 ok" → ['Harlan Voss', '4,200', 'ok'] */
export function numbered(text, n) {
  const out = Array(n).fill('');
  for (const m of String(text).matchAll(/^[ \t>*]*(\d+)(?:[.):]|[ \t])[ \t*]*(.+)$/gm)) if (m[1] >= 1 && m[1] <= n && !out[m[1] - 1]) out[m[1] - 1] = m[2].replace(/\*+/g, '').trim();
  return out;
}

/** Map.groupBy, which Node 20 lacks. */
export function group(rows, key) {
  const out = new Map();
  for (const r of rows) out.set(key(r), [...(out.get(key(r)) ?? []), r]);
  return [...out];
}

/** The difference in the share right (hidden minus real, in points), with a 95% range from resampling documents. */
export function difference(rows, times = 10000) {
  const docs = group(rows, (r) => r.doc).map(([, x]) => [x.length, x.reduce((s, r) => s + (r.hidden - r.real), 0)]);
  let seed = 1;
  const random = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const share = (pick) => { let n = 0, d = 0; for (const [a, b] of pick) { n += a; d += b; } return 100 * d / (n || 1); };
  const all = Array.from({ length: times }, () => share(docs.map(() => docs[Math.floor(random() * docs.length)]))).sort((a, b) => a - b);
  return { points: share(docs), range: [all[Math.floor(0.025 * times)], all[Math.floor(0.975 * times)]] };
}
