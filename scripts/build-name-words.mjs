// Builds src/name-words.js from SCOWL's word lists and Wikidata's given names:
//   NAME_WORDS: the first names and surnames in data/names.json that are also common English words (SCOWL size 35:
//     "mark", "rose", "baker", "mike"), so a name rule can tell "greg" (a name) from "will" (a word) in lower case.
//   MORE_FIRST: given names from outside the US lists (Priya, Rajesh, Günter), from Wikidata, kept only when the
//     larger dictionary (SCOWL size 60, with its affixes) has them neither as a word nor capitalized (a place, a
//     month, a brand: Canada, Tue, Nike).
//   ORG_ENDS: the words company names most often end in (Motors, Brewery, Airlines), from Wikidata's companies: the
//     last word of at least 15 of them, an English word, not a first name or surname ("Mills"), and not one of the
//     STOP words below, which end ordinary phrases and headings as often as company names ("Power Plant", "Data Center").
// Run when a list changes:
//   node scripts/build-name-words.mjs path/to/en_US.dic path/to/scowl-35.txt path/to/given-names.csv path/to/companies.csv
// en_US.dic and en_US.aff: https://github.com/en-wl/wordlist/releases, hunspell-en_US-<version>.zip (SCOWL size 60).
// scowl-35.txt: https://app.aspell.net/create?max_size=35&spelling=US&max_variant=0&diacritic=strip&special=hacker
//   &download=wordlist&encoding=utf-8&format=inline (one word a line after the "---" line).
// given-names.csv: the Wikidata Query Service's CSV for
//   SELECT ?label ?links WHERE { VALUES ?type { wd:Q12308941 wd:Q11879590 wd:Q3409032 } ?item wdt:P31 ?type ;
//     wikibase:sitelinks ?links ; rdfs:label ?label . FILTER(?links >= 1) FILTER(LANG(?label) = "en") }
// (male, female and unisex given names with their English label and how many Wikipedias have a page on them).
// companies.csv: the same service's CSV for
//   SELECT ?label WHERE { VALUES ?type { wd:Q4830453 wd:Q783794 wd:Q891723 wd:Q6881511 wd:Q167037 } ?item wdt:P31 ?type ;
//     wikibase:sitelinks ?links ; rdfs:label ?label . FILTER(?links >= 2) FILTER(LANG(?label) = "en") }
// (businesses, companies, public companies, enterprises and corporations with a page in 2 or more Wikipedias).
//
// SCOWL: Copyright 2000-2026 by Kevin Atkinson. Permission to use, copy, modify, distribute, and sell any part of
// SCOWLv2, or word lists created from it, is hereby granted without fee, provided that the above copyright notice
// appears in all copies and that both the above copyright notice and this notice appear in supporting documentation.
// Wikidata: CC0 1.0 (public domain dedication).
import { readFileSync, writeFileSync } from 'node:fs';

const MIN_LINKS = 3; // a given name with a page in 3 or more Wikipedias; fewer brought in more words than names
const MIN_COMPANIES = 15;
const STOP = new Set(`plant works games bus factory power exchange network store line press center service house development records
  express system mobile gas music market lines studio industry oil club digital design life world post radio books instruments
  enterprise audio republic production alliance auto one gold city investment sport solar water food arms shop computer film
  estate tea vision equipment air sciences son paper distribution industrial land markets station farm property security
  materials finance car park news video travel championship care mart data cable bar online education organization mill port
  engines machinery homes publications card internet federation taxi chicken plus cream tire bell fitness star states beer team
  automobile arts grill sugar council home trucks metals project king storage drug graphics investors zone school warehouse boats
  cargo centers smith pharmacy commission supply offshore partnership cycles glass commerce tools laboratory jeans steel toys shoes
  cars rail computers chemical chemicals bikes bicycles vehicles minerals mines pizza dairy inn hotel china japan pacific research
  resources motor drilling automation`.split(/\s+/));

const dicPath = process.argv[2];
const aff = readFileSync(dicPath.replace(/\.dic$/, '.aff'), 'utf8');
// affix rules: flag → { prefix, cross, rules: [{ strip, add, cond }] }
const affixes = {};
for (const line of aff.split('\n')) {
  const p = line.trim().split(/\s+/);
  if (!/^(?:PFX|SFX)$/.test(p[0]) || p.length < 4) continue;
  if (p.length === 4) { affixes[p[1]] = { prefix: p[0] === 'PFX', cross: p[2] === 'Y', rules: [] }; continue; }
  const cond = p[4] === '.' ? null : new RegExp(p[0] === 'PFX' ? `^${p[4]}` : `${p[4]}$`);
  affixes[p[1]].rules.push({ strip: p[2] === '0' ? '' : p[2], add: p[3] === '0' ? '' : p[3].split('/')[0], cond });
}
const apply = (w, a) => a.rules.filter((r) => !r.cond || r.cond.test(w)).map((r) => (a.prefix
  ? r.add + w.slice(r.strip.length)
  : w.slice(0, w.length - r.strip.length) + r.add));
const lower = new Set(), upper = new Set();
for (const line of readFileSync(dicPath, 'utf8').split('\n').slice(1)) {
  const [base, flags = ''] = line.trim().split('/');
  if (!/^\p{L}+$/u.test(base ?? '')) continue;
  const forms = [base];
  const pre = [...flags].map((f) => affixes[f]).filter((a) => a?.prefix);
  for (const a of [...flags].map((f) => affixes[f]).filter((a) => a && !a.prefix)) {
    for (const s of apply(base, a)) {
      forms.push(s);
      if (a.cross) for (const p of pre.filter((x) => x.cross)) forms.push(...apply(s, p));
    }
  }
  for (const p of pre) forms.push(...apply(base, p));
  for (const w of forms) (/^\p{Ll}/u.test(w) ? lower : upper).add(w.toLowerCase());
}

const names = JSON.parse(readFileSync(new URL('../data/names.json', import.meta.url), 'utf8'));
const first = new Set(names.first);
const more = new Set();
{
  for (const line of readFileSync(process.argv[4], 'utf8').trim().split('\n').slice(1)) {
    const i = line.lastIndexOf(',');
    const label = line.slice(0, i).replace(/^"|"$/g, '');
    if (+line.slice(i + 1) < MIN_LINKS || !/^\p{Lu}\p{Ll}{2,}$/u.test(label)) continue;
    const w = label.toLowerCase();
    if (!first.has(w) && !lower.has(w) && !upper.has(w)) more.add(w);
  }
}
const ends = new Map();
for (const label of readFileSync(process.argv[5], 'utf8').trim().split('\n').slice(1)) {
  const ws = label.replace(/^"|"$/g, '').replace(/[,.()]/g, ' ').trim().split(/\s+/);
  const w = ws[ws.length - 1];
  if (ws.length >= 2 && /^\p{Lu}\p{Ll}+$/u.test(w)) ends.set(w.toLowerCase(), (ends.get(w.toLowerCase()) ?? 0) + 1);
}
// a surname or first name could end a person's name instead ("Jordan Mills")
const named = new Set([...names.first, ...names.last]);
const orgEnds = [...ends].filter(([w, n]) => n >= MIN_COMPANIES && !STOP.has(w) && !named.has(w) && (lower.has(w) || lower.has(w.replace(/ies$/, 'y').replace(/s$/, ''))))
  .map(([w]) => w).sort();
const list35 = readFileSync(process.argv[3], 'utf8');
const common = new Set(list35.slice(list35.indexOf('\n---\n') + 5).split('\n').map((w) => w.trim()).filter((w) => /^\p{Ll}+$/u.test(w)));
const wordy = [...new Set([...names.first, ...names.last])].filter((w) => common.has(w)).sort();
writeFileSync(new URL('../src/name-words.js', import.meta.url), `// Generated by scripts/build-name-words.mjs from data/names.json, SCOWL's word lists and Wikidata's given names.
// Do not edit.
// SCOWL: Copyright 2000-2026 by Kevin Atkinson. Permission to use, copy, modify, distribute, and sell any part of
// SCOWLv2, or word lists created from it, is hereby granted without fee, provided that the above copyright notice
// appears in all copies and that both the above copyright notice and this notice appear in supporting documentation.
// Kevin Atkinson makes no representations about the suitability of this database for any purpose. It is provided
// "as is" without express or implied warranty. Wikidata: CC0 1.0.

// The first names and surnames that are also common English words.
export const NAME_WORDS = ${JSON.stringify(wordy.join(' '))};
// Given names from outside the US lists that are not English words, places or months.
export const MORE_FIRST = ${JSON.stringify([...more].sort().join(' '))};
// Words company names often end in.
export const ORG_ENDS = ${JSON.stringify(orgEnds.join(' '))};
`);
console.log(`dictionary: ${lower.size} words, ${upper.size} capitalized; name words: ${wordy.length}; more first names: ${more.size}; company endings: ${orgEnds.length}`);
