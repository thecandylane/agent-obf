// agent-obf beside other tools that hide personal data, on documents none of its rules were tuned on.
//
//   uv run --with pyarrow --with pandas python eval/fetch.py     the documents, once (260 MB of public datasets)
//   node eval/compare/run.mjs                    score the finds saved in eval/compare/finds (seconds, no Docker)
//   node eval/compare/run.mjs --run              run every tool again on this machine, then score that
//   node eval/compare/run.mjs --run presidio,agent-obf --limit 10   some of them, on ten documents of each set
//   node eval/compare/run.mjs --texts in.jsonl   write the texts, to run a tool that is not here (a cloud service, say)
//   node eval/compare/run.mjs --add dlp=out.jsonl   and score what it found: {"key", "spans": [[start, end, "kind"]]} a
//                                                line, offsets in UTF-16 units (JavaScript, Java and C# strings)
//   --json out.json   every number;   --save   keep a full --run as the saved finds (offsets only, never text)
//
// The other tools run in containers built from eval/compare/Dockerfile: no network, a read-only disk, no privileges, a
// third of the processor. They are given the text and never the labels. A run that stops picks up where it was. Every
// tool, this one included, is scored from the spans it hides by the same function, eval/score.js.
import { createHash } from 'node:crypto';
import { spawn, spawnSync, execSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { scoreDoc, summarize, wilson, mask } from '../score.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); if (i === -1) return undefined; const v = args[i + 1]; return v && !v.startsWith('--') ? v : ''; };
const OURS = ['agent-obf', 'agent-obf-rules', 'gliner', 'privacy-filter']; // one pass of the app's own detectors gives all four
const TOOLS = { // name: [what the table calls it, Docker target]
  'agent-obf': ['**agent-obf**, rules + both models'],
  'agent-obf-rules': ['agent-obf, rules only'],
  'privacy-filter': ['OpenAI privacy-filter, alone'],
  gliner: ['GLiNER-PII base, alone'],
  detars: ['DeTars-PII 3.1.1', 'detars'],
  cloakroom: ['Cloakroom 1.6.1', 'cloakroom'],
  'presidio-companies': ['Presidio 2.2.366, companies on', 'presidio'],
  presidio: ['Presidio 2.2.366, as shipped', 'presidio'],
  'llm-guard-all': ['LLM Guard 0.3.16, companies and addresses on', 'llm-guard'],
  'llm-guard': ['LLM Guard 0.3.16, as shipped', 'llm-guard'],
};
const SETS = [['nemotron_us_200', 'Forms, letters, records'], ['gretel_fin_en_100', 'Finance documents'], ['privacybench_messages', 'Email and Slack'],
  ['tab_train', 'Court cases'], ['privacybench_documents', 'Long documents']];

// --- the documents ---------------------------------------------------------------------------------------------
const limit = +(opt('--limit') || 1e9);
const manifest = JSON.parse(readFileSync(`${here}../splits.json`, 'utf8')).files;
const sets = SETS.map(([file, title]) => {
  const path = `${here}../data/compare/${file}.jsonl`;
  if (!existsSync(path)) { console.error(`No ${path}. Run: uv run --with pyarrow --with pandas python eval/fetch.py`); process.exit(2); }
  const raw = readFileSync(path);
  if (createHash('sha256').update(raw).digest('hex') !== manifest[`compare/${file}.jsonl`]?.sha256) { console.error(`${path} is not the file eval/splits.json records.`); process.exit(2); }
  const rows = raw.toString('utf8').trim().split('\n').map((l) => JSON.parse(l)).slice(0, limit);
  for (const r of rows) r.key = createHash('sha1').update(r.text).digest('hex');
  return { file, title, rows };
});
const docs = sets.flatMap((s) => s.rows);
if (opt('--texts')) { writeFileSync(opt('--texts'), docs.map((r) => JSON.stringify({ key: r.key, text: r.text }) + '\n').join('')); console.log(`wrote ${docs.length} texts to ${opt('--texts')}`); process.exit(0); }

// --- run the tools ---------------------------------------------------------------------------------------------
const read = (path) => new Map(existsSync(path) ? readFileSync(path, 'utf8').split('\n').flatMap((l) => { try { const r = JSON.parse(l); return [[r.doc ?? r.key, r.spans]]; } catch { return []; } }) : []);
const saved = `${here}finds/`, fresh = `${here}out/`;
const file = (dir, name) => `${dir}${name}.jsonl`;
const running = args.includes('--run');
const asked = running && opt('--run') ? opt('--run').split(',') : Object.keys(TOOLS);
const unknown = asked.filter((n) => !TOOLS[n]);
if (unknown.length) { console.error(`no tool called ${unknown.join(', ')}: ${Object.keys(TOOLS).join(', ')}`); process.exit(2); }

async function runContainer(name) {
  const todo = docs.filter((r) => !read(file(fresh, name)).has(r.key));
  if (!todo.length) return;
  const image = `agent-obf-compare-${TOOLS[name][1]}`;
  console.error(`${name}: building ${image} (the first time downloads the tool and its model)`);
  if (spawnSync('docker', ['build', '-q', '--target', TOOLS[name][1], '-t', image, here], { stdio: ['ignore', 'ignore', 'inherit'] }).status) throw new Error(`${name}: docker build failed`);
  const cpus = Math.max(2, Math.floor(availableParallelism() / 3));
  const p = spawn('docker', ['run', '--rm', '-i', '--network', 'none', '--read-only', '--tmpfs', '/tmp:size=512m', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--pids-limit', '256', '--memory', '6g', '--cpus', String(cpus), '--user', '65534:65534', '-e', `OMP_NUM_THREADS=${cpus}`, '-e', 'HOME=/tmp', '-e', 'HF_HUB_OFFLINE=1', '-e', 'HF_MODULES_CACHE=/tmp/modules',
    image, 'python', 'tools.py', name], { stdio: ['pipe', 'pipe', 'pipe'] });
  let said = '', n = 0;
  p.stderr.on('data', (d) => { said = (said + d).slice(-3000); });
  p.stdin.on('error', () => {}); // it stopped early: the exit code says so below
  p.stdin.end(todo.map((r) => JSON.stringify({ key: r.key, text: r.text }) + '\n').join(''));
  const done = new Promise((resolve) => p.on('close', resolve));
  for await (const line of createInterface({ input: p.stdout })) {
    appendFileSync(file(fresh, name), line + '\n');
    if (++n % 50 === 0) console.error(`${name}: ${n} of ${todo.length}`);
  }
  const code = await done;
  if (code || n !== todo.length) throw new Error(`${name} stopped after ${n} of ${todo.length} documents${code === 137 ? ' (killed: Docker needs 8 GB of memory for the long ones)' : ''}. Run it again to go on.\n${said}`);
}

async function runOurs() { // the models once, kept as they answered; the rules every time, since they take milliseconds
  const { scrub } = await import('../../src/node.js');
  const cache = file(fresh, 'models');
  const have = new Map(existsSync(cache) ? readFileSync(cache, 'utf8').split('\n').flatMap((l) => { try { const r = JSON.parse(l); return [[r.key, r.found]]; } catch { return []; } }) : []);
  const todo = docs.filter((r) => !have.has(r.key));
  if (todo.length) {
    const { createPool } = await import('../../src/detect/pool.js');
    const pool = await createPool(['gliner-pii', 'privacy-filter']); // as the app asks
    for (const [n, r] of todo.entries()) {
      const found = await pool.find(r.text);
      if (found.failed.length) throw new Error(`agent-obf: ${found.failed}`);
      have.set(r.key, [...found]);
      appendFileSync(cache, JSON.stringify({ key: r.key, found }) + '\n');
      if ((n + 1) % 50 === 0) console.error(`agent-obf: ${n + 1} of ${todo.length}`);
    }
    await pool.close();
  }
  const out = Object.fromEntries(OURS.map((n) => [n, '']));
  for (const r of docs) {
    const found = have.get(r.key);
    const spans = (x) => x.spans.map((s) => [s.start, s.end, s.id.replace(/_\d+$/, '')]);
    const alone = (d) => found.filter((f) => f.detector === d && !f.maybe && f.text).flatMap((f) => { // a find is a value: hide it everywhere
      const at = [];
      for (let i = r.text.indexOf(f.text); i !== -1; i = r.text.indexOf(f.text, i + f.text.length)) at.push([i, i + f.text.length, f.type]);
      return at;
    });
    const all = { 'agent-obf': spans(scrub(r.text, { found })), 'agent-obf-rules': spans(scrub(r.text)), gliner: alone('gliner-pii'), 'privacy-filter': alone('privacy-filter') };
    for (const n of OURS) out[n] += JSON.stringify({ key: r.key, spans: all[n] }) + '\n';
  }
  for (const n of OURS) writeFileSync(file(fresh, n), out[n]);
}

if (running) {
  mkdirSync(fresh, { recursive: true });
  if (asked.some((n) => OURS.includes(n))) await runOurs();
  for (const n of asked) if (!OURS.includes(n)) await runContainer(n); // one at a time, so the times are not each other's
}

// --- score -----------------------------------------------------------------------------------------------------
const COMPANY = /^(?:company|company_name|ORG|ORGANIZATION)$/;
const entries = asked.map((n) => [n, TOOLS[n][0], file(running ? fresh : saved, n)]);
for (let i = 0; i < args.length; i++) if (args[i] === '--add') { const [n, path] = args[i + 1].split(/=(.*)/s); entries.push([n, n, path]); }
const results = {}, leaked = {};
for (const [name, title, path] of entries) {
  const finds = read(path);
  const missing = docs.filter((r) => !finds.has(r.key)).length;
  if (missing) { console.error(`${name}: left out, ${missing} of ${docs.length} documents have no answer in ${path}`); continue; }
  leaked[name] = new Set();
  results[name] = { title, sets: Object.fromEntries(sets.map((s) => {
    const scored = s.rows.map((r) => scoreDoc(r, mask(r.text, finds.get(r.key))));
    s.rows.forEach((r, i) => { if (scored[i].leaks.some((m) => m.whole)) leaked[name].add(r.key); });
    const t = summarize(scored);
    const but = (test) => scored.filter((d) => d.leaks.some(test)).length;
    return [s.file, { docs: t.docs, whole: t.wholeDocs, any: t.leakedDocs, wholeNoCompanies: but((m) => m.whole && !COMPANY.test(m.label)), anyNoCompanies: but((m) => !COMPANY.test(m.label)),
      identifiers: t.direct, removed: t.directRemoved, plain: t.plain, plainCut: t.plainCut }];
  })) };
}

const pct = (k, n) => `${(100 * k / (n || 1)).toFixed(1)}%`;
const range = (k, n) => wilson(k, n).map((x) => (100 * x).toFixed(0)).join('–');
const table = (head, cell) => console.log(`| ${head} | ${sets.map((s) => s.title).join(' | ')} |\n|---|${sets.map(() => '---|').join('')}\n`
  + Object.values(results).map((r) => `| ${r.title} | ${sets.map((s) => cell(r.sets[s.file])).join(' | ')} |`).join('\n') + '\n');
console.log(`${docs.length} documents: ${sets.map((s) => `${s.rows.length} ${s.title.toLowerCase()}`).join(', ')}\n`);
console.log('Documents that leak, lower is better. First: an identifier can still be read in full [95% range]. Second: even one word of one is left.\n');
table('Leaks', (x) => `${pct(x.whole, x.docs)} [${range(x.whole, x.docs)}] · ${pct(x.any, x.docs)}`);
console.log(`| Can still be read in full | ${sets.map((s) => s.title).join(' | ')} | Ordinary text hidden by mistake |\n|---|${sets.map(() => '---|').join('')}---|\n` + Object.values(results).map((r) => {
  const all = Object.values(r.sets), sum = (k) => all.reduce((n, x) => n + x[k], 0);
  return `| ${r.title} | ${sets.map((s) => pct(r.sets[s.file].whole, r.sets[s.file].docs)).join(' | ')} | ${pct(sum('plainCut'), sum('plain'))} |`;
}).join('\n') + '\n');
table('Leaks, company names not counted', (x) => `${pct(x.wholeNoCompanies, x.docs)} · ${pct(x.anyNoCompanies, x.docs)}`);
table('Identifiers removed', (x) => pct(x.removed, x.identifiers));
table('Ordinary text hidden by mistake', (x) => pct(x.plainCut, x.plain));
if (leaked['agent-obf']) {
  console.log('Document by document, an identifier readable in full: after the other tool only · after agent-obf only');
  for (const n of Object.keys(results)) if (n !== 'agent-obf') console.log(`  ${n.padEnd(20)} ${String([...leaked[n]].filter((k) => !leaked['agent-obf'].has(k)).length).padStart(4)} · ${[...leaked['agent-obf']].filter((k) => !leaked[n].has(k)).length}`);
}
if (running) for (const n of asked) {
  const a = read(file(saved, n)), b = read(file(fresh, n));
  const both = docs.filter((r) => a.has(r.key) && b.has(r.key));
  const same = both.filter((r) => JSON.stringify(mask(r.text, a.get(r.key)).spans) === JSON.stringify(mask(r.text, b.get(r.key)).spans)).length;
  if (both.length) console.log(`${n}: hides the same text as the saved run in ${same} of ${both.length} documents`);
}
let commit = 'unknown';
try { commit = execSync('git describe --always --dirty', { cwd: here }).toString().trim(); } catch {}
if (opt('--json')) writeFileSync(opt('--json'), JSON.stringify({ date: new Date().toISOString(), commit, limit: limit < 1e9 ? limit : null, results }, null, 2) + '\n');
if (args.includes('--save')) {
  if (!running || limit < 1e9) { console.error('--save needs a full --run'); process.exit(2); }
  mkdirSync(saved, { recursive: true });
  // offsets only, overlaps joined: which stretches of each document the tool hides (`doc`, not `key`: secret scanners
  // take a hash named key for a credential)
  for (const n of asked) if (results[n]) {
    const finds = read(file(fresh, n));
    writeFileSync(file(saved, n), docs.map((r) => JSON.stringify({ doc: r.key, spans: mask(r.text, finds.get(r.key)).spans.map((x) => [x.start, x.end]) }) + '\n').join(''));
  }
}
