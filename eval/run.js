// Scores the engine on the frozen benchmark splits that eval/fetch.py builds.
//
//   node eval/run.js                      dev split, every set
//   node eval/run.js --set tab --misses PERSON
//   node eval/run.js --model qwen3:8b --limit 50
//   node eval/run.js --set privacybench --kind pdf,docx   only rows of those kinds (PrivacyBench's pages)
//   node eval/run.js --detectors privacy-filter   local model detectors, each in its own worker thread
//   node eval/run.js --detectors gliner-pii --min-score 0.3   a different score cut-off (dev only, to calibrate)
//   node eval/run.js --detectors gliner-pii,bert-base-ner --min-score bert-base-ner=0.8   one detector's cut-off
//   node eval/run.js --detectors gliner-pii --cache DIR   keep each detector's finds per document in DIR/<name>.jsonl
//                                         at a low cut-off, so calibrating and combining re-use one model pass. A
//                                         file made elsewhere in the same shape ({ key, ms, found }) is read too.
//   node eval/run.js --strict             strict mode (scrub's strict option): every word that may be a name
//   node eval/run.js --save               write eval/baseline-dev.json from this run (rules only)
//   node eval/run.js --check              fail if this run is worse than eval/baseline-dev.json
//   node eval/run.js --split holdout --reason "v2 detectors, before release"
//                                         holdout: never tune against it; every run is logged in eval/holdout-log.jsonl
//   node eval/run.js --json out.json      every number, for a report
//
// The headline is the leak rate: the share of documents that still hold a direct identifier, or a word of one, after
// scrubbing. "in full" is the share where a whole one can still be read. Each rate carries a 95% Wilson interval.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scrub, CATEGORIES } from '../src/node.js';
import { findWithModel } from '../src/llm.js';
import { createPool } from '../src/detect/pool.js';
import { MODELS } from '../src/detect/registry.js';
import { scoreDoc, summarize, wilson, isDepartment } from './score.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); return i === -1 ? dflt : args.splice(i, 2)[1]; };
const flag = (name) => { const i = args.indexOf(name); if (i !== -1) args.splice(i, 1); return i !== -1; };
const split = opt('--split', 'dev');
const only = opt('--set');
const model = opt('--model');
const detectors = opt('--detectors', '').split(',').filter(Boolean);
const limit = +opt('--limit', 1e9);
const kinds = opt('--kind', '').split(',').filter(Boolean);
const minScore = opt('--min-score', ''); // score cut-offs, for calibration on dev: 0.3 for all, or name=0.3,name=0.6
const cacheDir = opt('--cache');
const showMisses = opt('--misses');
const reason = opt('--reason');
const jsonOut = opt('--json');
const allOn = flag('--all-categories');
const strict = flag('--strict');
const save = flag('--save');
const check = flag('--check');
if (!['dev', 'holdout'].includes(split)) throw new Error('--split is dev or holdout');
if (split === 'holdout' && showMisses) {
  console.error('--misses shows dev documents only: reading what the holdout missed is tuning against it.');
  process.exit(2);
}
if (split === 'holdout' && !reason) {
  console.error('The holdout is for checking a finished change, not for tuning. Say why with --reason "..."; the run is logged.');
  process.exit(2);
}

const manifest = JSON.parse(readFileSync(`${here}splits.json`, 'utf8'));
const dir = `${here}data/${split}/`;
if (!existsSync(dir)) { console.error(`No ${dir}. Run: uv run --with pyarrow --with pandas python eval/fetch.py`); process.exit(2); }
const files = readdirSync(dir).filter((f) => f.endsWith('.jsonl') && (!only || f.startsWith(only))).sort();

// Every detector runs at the lowest cut-off asked for and is then cut at its own. That gives what a run at its own
// cut-off gives: a span that a lower one lets in scores below every span kept at the higher one, so it never wins
// an overlap against them.
const cuts = Object.fromEntries(minScore.split(',').filter((s) => s.includes('=')).map((s) => s.split('=')).map(([k, v]) => [k, +v]));
const cutOf = (name) => cuts[name] ?? (minScore && !minScore.includes('=') ? +minScore : MODELS[name]?.minScore ?? 0.5);
const floor = cacheDir ? 0.01 : Math.min(...detectors.map(cutOf));
const cached = Object.fromEntries(detectors.map((name) => [name, new Map()]));
const keyOf = (text) => createHash('sha1').update(text).digest('hex');
if (cacheDir) {
  mkdirSync(cacheDir, { recursive: true });
  for (const name of detectors) {
    const path = `${cacheDir}/${name}.jsonl`;
    if (existsSync(path)) for (const l of readFileSync(path, 'utf8').split('\n')) if (l) { const c = JSON.parse(l); cached[name].set(c.key, c); }
  }
}
// a pool of the detectors that still lack a document; each document is sent only if it lacks one
const texts = files.flatMap((f) => readFileSync(dir + f, 'utf8').trim().split('\n').slice(0, limit).map((l) => JSON.parse(l).text));
const need = detectors.filter((name) => texts.some((t) => !cached[name].has(keyOf(t))));
// without a cache or a cut-off of its own, a run asks as the app does, unsure finds included
const pool = need.length ? await createPool(need, cacheDir || minScore ? { minScore: floor } : {}) : null;
const categories = allOn ? Object.fromEntries(Object.keys(CATEGORIES).map((k) => [k, true])) : undefined;
const results = {};
const misses = [];
const times = [];
let skipped = 0, failed = 0;
for (const file of files) {
  const raw = readFileSync(dir + file);
  const want = manifest.files[`${split}/${file}`];
  if (!want || want.sha256 !== createHash('sha256').update(raw).digest('hex')) {
    console.error(`WARNING ${split}/${file} does not match eval/splits.json: these numbers are not comparable to earlier runs`);
  }
  const rows = raw.toString('utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => !kinds.length || kinds.includes(r.kind)).slice(0, limit);
  const docs = [];
  for (const row of rows) {
    const t0 = performance.now();
    const found = model ? await findWithModel(row.text, { model }) : [];
    skipped += found.skipped ?? 0;
    const run = need.filter((name) => !cached[name].has(keyOf(row.text)));
    if (run.length) {
      const t1 = performance.now();
      const more = await pool.find(row.text);
      failed += more.failed.length;
      if (cacheDir) for (const name of run) {
        if (more.failed.some((f) => f.startsWith(`${name}:`))) continue;
        const c = { key: keyOf(row.text), ms: performance.now() - t1, found: more.filter((f) => f.detector === name) };
        cached[name].set(c.key, c);
        appendFileSync(`${cacheDir}/${name}.jsonl`, JSON.stringify(c) + '\n');
      } else found.push(...more.filter((f) => f.maybe || f.score >= cutOf(f.detector)));
    }
    if (cacheDir) for (const name of detectors) found.push(...(cached[name].get(keyOf(row.text))?.found ?? []).filter((f) => f.score >= (minScore ? cutOf(name) : MODELS[name]?.maybeScore ?? cutOf(name))).map((f) => (f.score < cutOf(name) ? { ...f, maybe: true } : f)));
    const r = scrub(row.text, { categories, found, strict });
    times.push(performance.now() - t0);
    const d = scoreDoc(row, r);
    const told = r.residual.map((x) => x.text.toLowerCase());
    d.flags = told.length;
    const real = d.leaks.filter((m) => !(/^(?:org|company)/i.test(m.label) && isDepartment(m.value)));
    d.leaked = real.length > 0;
    d.silent = real.some((m) => { if (!m.whole) return false; const v = m.value.toLowerCase(); return !told.some((x) => x.includes(v) || (x.length > 3 && v.includes(x))); });
    docs.push(d);
    if (showMisses) for (const m of d.leaks) if (showMisses === 'all' || showMisses === m.label) {
      misses.push(`${file} ${m.label}: ${JSON.stringify(m.value)}  …${JSON.stringify(row.text.slice(Math.max(0, m.at - 50), m.at + m.value.length + 50))}`);
    }
  }
  results[file.replace(/\.jsonl$/, '')] = { ...summarize(docs), leakedNoDept: docs.filter((d) => d.leaked).length, silentDocs: docs.filter((d) => d.silent).length, flags: docs.reduce((a, d) => a + d.flags, 0) };
}
await pool?.close();

// --- report ---------------------------------------------------------------------------------------------------
const pct = (x) => (100 * x).toFixed(1);
const rate = (k, n) => { const [lo, hi] = wilson(k, n); return `${pct(n ? k / n : 0).padStart(5)}% [${pct(lo)}–${pct(hi)}]`; };
times.sort((a, b) => a - b);
const q = (p) => times[Math.min(times.length - 1, Math.floor(p * times.length))] ?? 0;
const using = [strict ? 'rules (strict)' : 'rules', ...detectors, ...(model ? [model] : [])];
console.log(`${split} · ${using.join(' + ')}${failed ? ` · ${failed} detector failure(s)` : ''}${allOn ? ' · every category on' : ''} · ${times.length} docs · ${q(0.5).toFixed(1)} ms median, ${q(0.95).toFixed(1)} ms p95${model ? ` · model skipped ${skipped} piece(s)` : ''}`);
console.log('\nset                        docs  leak rate (lower is better)  in full  direct removed              quasi removed  wrong text cut  split · merged ids');
for (const [name, t] of Object.entries(results)) {
  const c = t.consistency;
  console.log(name.padEnd(25) + String(t.docs).padStart(6) + '  ' + rate(t.leakedDocs, t.docs).padEnd(29) + `${pct(t.wholeDocs / (t.docs || 1))}%`.padStart(7) + '  ' + rate(t.directRemoved, t.direct).padEnd(28)
    + `${pct(t.quasi ? t.quasiRemoved / t.quasi : 0)}%`.padStart(13) + `${pct(t.plain ? t.plainCut / t.plain : 0)}%`.padStart(16)
    + (c.entities ? `${c.split}/${c.entities} · ${c.merged}/${c.ids}` : '-').padStart(20));
}
console.log('\nwithout general departments (score.js)  leak rate                   of these, silent: no "check this" note   notes a document');
for (const [name, t] of Object.entries(results)) console.log(name.padEnd(25) + String(t.docs).padStart(6) + '  ' + rate(t.leakedNoDept, t.docs).padEnd(28) + rate(t.silentDocs, t.docs).padEnd(40) + (t.flags / (t.docs || 1)).toFixed(1));
if (only || files.length === 1) {
  for (const [name, t] of Object.entries(results)) {
    console.log(`\n${name}: label                       n   removed  partial`);
    for (const [l, s] of Object.entries(t.labels).sort((a, b) => b[1].n - a[1].n)) {
      console.log(`  ${(s.tier === 'direct' ? '' : '~') + l}`.padEnd(34) + String(s.n).padStart(6) + `${pct(s.removed / s.n)}%`.padStart(9) + `${pct(s.partial / s.n)}%`.padStart(9));
    }
  }
}
if (misses.length) console.log('\n' + misses.slice(0, +(process.env.MISSES ?? 80)).join('\n'));

// --- what the run leaves behind -------------------------------------------------------------------------------
const headline = Object.fromEntries(Object.entries(results).map(([k, t]) => [k, {
  docs: t.docs, leakRate: t.leakedDocs / t.docs, leakRateInFull: t.wholeDocs / t.docs, leakRateNoDept: t.leakedNoDept / t.docs, silentRate: t.silentDocs / t.docs, flagsPerDoc: t.flags / t.docs, directRemoved: t.directRemoved / t.direct,
  quasiRemoved: t.quasi ? t.quasiRemoved / t.quasi : null, wrongCut: t.plainCut / t.plain,
  split: t.consistency.split, merged: t.consistency.merged,
}]));
let commit = 'unknown';
try { commit = execSync('git describe --always --dirty', { cwd: here }).toString().trim(); } catch {}
const run = { date: new Date().toISOString(), commit, split, detectors: using, allCategories: allOn, ...(strict ? { strict } : {}), limit: limit < 1e9 ? limit : null, headline };
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ ...run, results }, null, 2));
if (split === 'holdout') appendFileSync(`${here}holdout-log.jsonl`, JSON.stringify({ ...run, reason }) + '\n');

const basePath = `${here}baseline-dev.json`;
const comparable = split === 'dev' && !model && !detectors.length && !allOn && !strict && limit >= 1e9 && !only && !kinds.length;
if (save) {
  if (!comparable) { console.error('--save needs a full rules-only dev run'); process.exit(2); }
  writeFileSync(basePath, JSON.stringify(run, null, 2) + '\n');
  console.log(`\nsaved ${basePath}`);
}
if (check) {
  if (!comparable) { console.error('--check needs a full rules-only dev run'); process.exit(2); }
  // The rules are deterministic, so any change shows; the slack only absorbs float noise.
  const base = JSON.parse(readFileSync(basePath, 'utf8')).headline;
  const worse = [];
  for (const [k, b] of Object.entries(base)) {
    const n = headline[k];
    if (!n) { worse.push(`${k}: missing`); continue; }
    if (n.leakRate > b.leakRate + 1e-9) worse.push(`${k}: leak rate ${pct(b.leakRate)}% → ${pct(n.leakRate)}%`);
    if (n.directRemoved < b.directRemoved - 1e-9) worse.push(`${k}: direct removed ${pct(b.directRemoved)}% → ${pct(n.directRemoved)}%`);
    if (n.wrongCut > b.wrongCut + 0.002) worse.push(`${k}: wrong text cut ${pct(b.wrongCut)}% → ${pct(n.wrongCut)}%`);
    if (n.merged > b.merged) worse.push(`${k}: merged ids ${b.merged} → ${n.merged}`);
  }
  if (worse.length) { console.error('\nWorse than eval/baseline-dev.json:\n  ' + worse.join('\n  ')); process.exit(1); }
  console.log('\nno worse than eval/baseline-dev.json');
}
