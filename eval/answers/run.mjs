// Are an AI's answers as good when the names are hidden? The same questions about the same documents, asked twice: once
// with the real text, once with what agent-obf would send, the placeholders in the answer then restored.
//
//   node eval/answers/run.mjs                    score the answers saved here (a second; no AI, no account)
//   --round 1   48 documents; 2, 34 more. Both found bugs. 1b and 2b: the same questions again after the fixes.
//               3, the default: 46 documents nobody had looked at, asked after the fixes
//   node eval/answers/run.mjs --misses           and list every question the two did not both get right
//   node eval/answers/run.mjs --run [claude,grok]    ask again, with your own accounts; continues where it stopped
//   node eval/answers/run.mjs --run mine --ai 'mine=ollama run qwen3:8b'    any command that reads a prompt on stdin
//   --width 6   how many to ask at once (3);   --questions   write new questions;   --save   keep a full --run as the
//   saved answers
//
// Asking needs the documents (eval/fetch.py) and the two models agent-obf runs.
// Every AI gets every document, both ways, with the same words around it and no hint about placeholders. It has no
// tools and runs in an empty folder, so the document is all it sees. The questions were written from the real text
// before anything was asked, a third by each AI, and each was checked by another; rules, not an AI, mark the answers.
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { scrub, restore } from '../../src/node.js';
import { wilson } from '../score.js';
import { difference, group, norm, numbered, right } from './grade.js';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); if (i === -1) return undefined; const v = args[i + 1]; return v && !v.startsWith('--') ? v : ''; };
const at = opt('--round') || '3', round = parseInt(at, 10); // 2b: round 2's questions again, after the fixes
const here = fileURLToPath(new URL('.', import.meta.url)), saved = `${here}${at}/`, fresh = `${here}out/${at}/`;
const SYSTEM = 'You answer questions about a document. Use only the document.';
const omp = (model) => ['omp', '-p', '--model', model, '--no-tools', '--no-session', '--no-skills', '--no-rules', '--no-context-files', '--no-extensions', '--no-lsp', '--no-title', '--max-cost', '0.25', '--system-prompt', SYSTEM];
const AIS = { // name: [what the table calls it, the command]
  claude: ['Claude Sonnet 5.6', ['claude', '-p', '--model', 'claude-sonnet-5-6', '--safe-mode', '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence', '--system-prompt', SYSTEM]],
  grok: ['Grok 4.7', omp('xai-oauth/grok-4.7')],
  deepseek: ['DeepSeek V4 Pro', omp('openrouter/deepseek/deepseek-v4-pro')],
};
const WRITERS = Object.keys(AIS);
if (opt('--ai')) { const [name, command] = opt('--ai').split(/=(.*)/s); AIS[name] = [name, command.split(' ')]; }
const lines = (path) => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

function documents() { // up to 16 of each kind a round: long enough to ask about, four or more different identifiers, in the order of their hash
  // round 3 is drawn from a set of its own, 24 of each; no long document was left that had not been used
  const sets = round === 3 ? [['answers/nemotron_us_100', 'Forms, letters, records'], ['answers/gretel_fin_en_100', 'Finance documents']]
    : [['compare/nemotron_us_200', 'Forms, letters, records'], ['compare/gretel_fin_en_100', 'Finance documents'], ['compare/privacybench_documents', 'Long documents']];
  const each = round === 3 ? [0, 24] : [16 * (round - 1), 16 * round];
  return sets.flatMap(([file, title]) => lines(`${here}../data/${file}.jsonl`)
    .filter((d) => d.text.length >= 700 && new Set(d.spans.filter((s) => s.tier === 'direct').map((s) => d.text.slice(s.start, s.end).toLowerCase())).size >= 4)
    .map((d) => ({ doc: createHash('sha1').update(d.text).digest('hex'), set: title, text: d.text }))
    .sort((a, b) => (a.doc < b.doc ? -1 : 1)).slice(...each));
}

const empty = mkdtempSync(`${tmpdir()}/answers-`);
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDE/.test(k)));
const once = (ai, prompt) => new Promise((resolve, reject) => {
  const [command, ...rest] = AIS[ai][1];
  const p = spawn(command, rest, { cwd: empty, env, timeout: 240_000 });
  let out = '', err = '';
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
  p.on('error', reject); p.stdin.on('error', () => {});
  p.on('close', (code) => (code || !out.trim() ? reject(new Error(`${ai} (${code}): ${(err + out).slice(-300)}`)) : resolve(out.trim())));
  p.stdin.end(prompt);
});
async function ask(ai, prompt) {
  for (let i = 0; ; i++) try { return await once(ai, prompt); } catch (e) { if (i === 2) throw e; await new Promise((r) => setTimeout(r, 5000 * (i + 1))); }
}
async function each(items, width, work) { // a few at a time
  const left = [...items];
  await Promise.all(Array.from({ length: width }, async () => { while (left.length) await work(left.shift()); }));
}

const WRITE = `Write four questions about the document above, to test whether someone read it well.
1. "who": the answer is the name of a person or a company.
2. "link": it takes two different places in the document to answer; the answer is a name, a role, a date or an amount.
3. "fact": the question names a person or a company from the document; the answer is not a name (an amount, a date, a term, a decision).
4. "work out": the answer is not written in the document but follows from it (a sum, a difference, a count, which came first).
Each question must make sense on its own and have exactly one right answer. Answers to 1, 2 and 3 are copied word for word from the document, eight words at most; the answer to 4 is a number, a name, yes or no. No question may contain its own answer. Never ask for a password, a key or a card, account or ID number.
Reply with four lines of JSON and nothing else: {"kind":"who","q":"...","a":"..."}`;
const CHECK = `Someone proposes these questions about the document above, with answers. For each, reply on one line with its number and "ok" or "bad". "ok" only if the answer is right and no other answer would be. Nothing else.`;

if (args.includes('--questions')) {
  mkdirSync(fresh, { recursive: true });
  const path = `${fresh}questions.jsonl`, have = new Set(lines(path).map((x) => x.doc));
  await each([...documents().entries()].filter(([, d]) => !have.has(d.doc)), +(opt('--width') || 4), async ([i, d]) => {
    const by = WRITERS[i % 3], checkedBy = WRITERS[(i + 1) % 3];
    const flat = (s) => s.replace(/\s+/g, ' ');
    try {
    const questions = (await ask(by, `${d.text}\n\n---\n${WRITE}`)).split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } })
      .filter((x) => x.q && x.a && !` ${norm(x.q)} `.includes(` ${norm(x.a)} `) && (x.kind === 'work out' || flat(d.text).includes(flat(String(x.a)))));
    const says = numbered(await ask(checkedBy, `${d.text}\n\n---\n${CHECK}\n\n${questions.map((x, n) => `${n + 1}. ${x.q} Answer: ${x.a}`).join('\n')}`), questions.length);
    const kept = questions.filter((_, n) => /^ok\b/i.test(says[n])).map((x) => ({ kind: x.kind, q: x.q, a: String(x.a) }));
    appendFileSync(path, JSON.stringify({ doc: d.doc, set: d.set, by, checkedBy, written: questions.length, questions: kept }) + '\n');
    console.error(`${by} wrote ${questions.length}, ${checkedBy} kept ${kept.length}`);
    } catch (e) { console.error(`left for the next --questions: ${e.message.slice(0, 200)}`); }
  });
  process.exit(0);
}

const asked = opt('--run') ? opt('--run').split(',') : WRITERS;
const questions = lines(`${here}${round}/questions.jsonl`).filter((x) => x.questions.length);
if (args.includes('--run')) {
  mkdirSync(fresh, { recursive: true });
  const found = new Map([`${here}../compare/out/models.jsonl`, `${here}out/models.jsonl`].flatMap(lines).map((x) => [x.key, x.found]));
  const texts = new Map(documents().map((d) => [d.doc, d.text]));
  if (questions.some((x) => !texts.has(x.doc))) { console.error('The documents are missing: uv run --with pyarrow --with pandas python eval/fetch.py'); process.exit(2); }
  const todo = questions.filter((x) => !found.has(x.doc)); // the two models read each document once
  if (todo.length) {
    const { createPool } = await import('../../src/detect/pool.js');
    const pool = await createPool(['gliner-pii', 'privacy-filter']);
    for (const x of todo) {
      const f = await pool.find(texts.get(x.doc));
      if (f.failed.length) throw new Error(`agent-obf: ${f.failed}`);
      found.set(x.doc, [...f]);
      appendFileSync(`${here}out/models.jsonl`, JSON.stringify({ key: x.doc, found: [...f] }) + '\n');
    }
    await pool.close();
  }
  const jobs = questions.flatMap((x) => {
    const text = texts.get(x.doc), hidden = scrub(text, { found: found.get(x.doc) });
    let session = hidden.session, key = hidden.key;
    const put = (t, qs) => `${t}\n\n---\nAnswer these questions about the document above. One line for each, starting with its number: only the answer, as short as possible, copied word for word from the document where it is there.\n\n${qs.map((q, n) => `${n + 1}. ${q}`).join('\n')}`;
    const qs = x.questions.map(({ q }) => { const r = scrub(q, { session }); session = r.session; key = r.key; return r.text; }); // as the gateway does: one key for the document and what is asked
    return [{ doc: x.doc, arm: 'real', n: qs.length, prompt: put(text, x.questions.map(({ q }) => q)), back: (a) => a },
      { doc: x.doc, arm: 'hidden', n: qs.length, prompt: put(hidden.text, qs), back: (a) => restore(a, key) }];
  });
  if (args.includes('--dry')) { const j = jobs.filter((x) => x.arm === 'hidden'); console.log(j[+opt('--dry') || 0].prompt); process.exit(0); }
  await Promise.all(asked.map(async (ai) => {
    const path = `${fresh}${ai}.jsonl`, have = new Set(lines(path).map((x) => x.doc + x.arm));
    let n = have.size;
    await each(jobs.filter((j) => !have.has(j.doc + j.arm)), +(opt('--width') || 3), async (j) => {
      const said = await ask(ai, j.prompt);
      appendFileSync(path, JSON.stringify({ doc: j.doc, arm: j.arm, answers: numbered(j.back(said), j.n), ...(j.arm === 'hidden' ? { asSent: numbered(said, j.n) } : {}) }) + '\n');
      if (++n % 16 === 0) console.error(`${ai}: ${n} of ${jobs.length}`);
    });
  }));
}

// --- score -----------------------------------------------------------------------------------------------------
const pct = (k, n) => `${(100 * k / (n || 1)).toFixed(1)}%`;
const count = (rows, test) => rows.filter(test).length;
const signed = (x) => `${x > 0 ? '+' : ''}${x.toFixed(1)}`;
const everything = [];
for (const ai of asked) {
  const got = new Map(lines(`${args.includes('--run') ? fresh : saved}${ai}.jsonl`).map((x) => [x.doc + x.arm, x]));
  const missing = questions.filter((x) => !got.has(x.doc + 'real') || !got.has(x.doc + 'hidden')).length;
  if (missing) { console.error(`${ai}: left out, ${missing} of ${questions.length} documents have no answer`); continue; }
  for (const x of questions) x.questions.forEach((q, i) => {
    const real = got.get(x.doc + 'real').answers[i], hidden = got.get(x.doc + 'hidden').answers[i];
    everything.push({ ai, doc: x.doc, set: x.set, ...q, said: { real, hidden, asSent: got.get(x.doc + 'hidden').asSent[i] }, real: +right(real, q.a), hidden: +right(hidden, q.a) });
  });
}
const row = (title, x) => {
  const d = difference(x), r = count(x, (y) => y.real), h = count(x, (y) => y.hidden);
  return `| ${title} | ${pct(r, x.length)} (${r} of ${x.length}) | ${pct(h, x.length)} (${h} of ${x.length}) | ${signed(d.points)} points [${d.range.map(signed).join(' to ')}] | ${count(x, (y) => y.real && !y.hidden)} · ${count(x, (y) => !y.real && y.hidden)} |`;
};
const table = (head, groups) => console.log(`| ${head} | Right, real names | Right, names hidden and restored | Difference [95% range] | Only with real names · only with hidden |\n|---|---|---|---|---|\n${groups.map(([t, x]) => row(t, x)).join('\n')}\n`);
const by = (k) => group(everything, (x) => x[k]);
console.log(`${questions.reduce((n, x) => n + x.questions.length, 0)} questions about ${questions.length} documents, each asked with the real text and with the names hidden\n`);
if (everything.length) {
  table('AI', [...by('ai').map(([ai, x]) => [AIS[ai]?.[0] ?? ai, x]), ['All', everything]]);
  table('Question', by('kind'));
  table('Documents', by('set'));
}
if (args.includes('--misses')) for (const x of everything) if (!x.real || !x.hidden) console.log(`${x.ai} ${x.doc.slice(0, 8)} ${x.kind} | ${x.q}\n   expected ${x.a}\n   real     ${x.real ? 'ok ' : 'NO '} ${x.said.real}\n   hidden   ${x.hidden ? 'ok ' : 'NO '} ${x.said.hidden}   (as sent: ${x.said.asSent})`);
if (args.includes('--save')) for (const ai of asked) copyFileSync(`${fresh}${ai}.jsonl`, `${saved}${ai}.jsonl`);
