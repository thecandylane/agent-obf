#!/usr/bin/env node
// agent-obf: scrub a document before an AI model sees it, and put the real values back into the answer.
// Nothing leaves this machine unless you ask for it: text to the Ollama URL you give (--model), and a scrubbed note you
// confirm (feedback). `models pull` downloads from Hugging Face and sends no text.
import { readFileSync, writeFileSync, existsSync, statSync, lstatSync, readdirSync, mkdirSync, realpathSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { join, basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { scrub, restore, parseTermList, CATEGORIES } from '../src/node.js';
import { extract, decodeText } from '../src/docs.js';
import { findWithModel } from '../src/llm.js';
import { MODELS, modelsDir, pullModel, verifyModel, hasModel } from '../src/detect/models.js';
import { writeNew } from '../src/guard.js';

const HELP = `agent-obf: replace what identifies people and organizations with placeholders, locally.

  agent-obf scrub <file|->  [--out file|copy.docx] [--key file] [--terms file] [--detectors list] [--model name] [--ollama url]
                            [--on category] [--off category] [--keep value] [--strict] [--show]
  agent-obf review <file>    the same in your browser: see every change, check what may have been missed, and save the
                             words you hide to your word list (--terms client.txt keeps one list a client). It runs
                             the local models you have pulled. The page is on this machine only (--no-open: print it)
  agent-obf restore <file|-> --key file [--out file]
  agent-obf scrub-dir <folder> --out <folder> [--surrogates] [--jsonl corpus.jsonl]
                             every file, one key: the same person keeps one placeholder across the folder
  agent-obf table <data.csv> [--k 5] [--quasi a,b] [--direct c,d] [--keep-ids] [--out file] [--report file]
                             microdata: direct identifiers dropped, quasi-identifiers coarsened to k-anonymity
  agent-obf scan <path...> [--sarif file] [--skip-unreadable]
                             personal data in a repository or folder; exit 1 if any is found, 2 if a file
                             could not be read (--skip-unreadable: report it, but do not fail on it)
  agent-obf check <file|->   what would be replaced, as a list; writes nothing
  agent-obf models list|pull <name>|verify <name>
  agent-obf feedback "what happened" [--kind bug|missed|wrong|idea|other] [--contact email] [--no-diag] [--yes]
                             send a note to the maker: scrubbed first, shown in full, sent only when you say yes
  agent-obf daemon [--idle 30]  keep the model detectors loaded between runs (the agent hook starts it itself)
                             local model detectors: download pinned weights (checked by SHA-256), or check them

  Files: .txt .md .csv .json .eml .html, .docx .xlsx .pptx (with their author, company, comments and tracked changes),
  and .pdf through pdftotext (poppler) if it is installed. Recordings (.wav, .m4a, .mp3 and more) are transcribed
  on this machine first (agent-obf models pull whisper-base; formats other than WAV need ffmpeg, or a Mac).

  --terms   your own words to replace, one a line, "Teche Consulting = ORG" to name the type
            (default: ~/.config/agent-obf/terms.txt when it exists)
            "Teche Consulting = KEEP" leaves a word in, everywhere, unless another line hides it
  --detectors  local model detectors that read the text as well (scrub, check, review), comma-separated:
            ${Object.keys(MODELS).join(', ')}. Default: gliner-pii and privacy-filter, those you have pulled; "none" for the rules alone
            (each runs in its own thread; weights come from \`agent-obf models pull\`, never from the network)
  --model   also ask a local LLM (Ollama) what else identifies someone, e.g. qwen3:8b
  --ollama  Ollama's URL (default http://127.0.0.1:11434); only point it at a machine you trust
  --model-timeout  seconds the model may take over one piece of the text (default 120); past it the piece fails
  --allow-partial  write the result even when the model failed on some pieces (the rules alone checked those)
  --key     where the key (placeholder → real value) is written; default <file>.key.json, readable only by you
  --on/--off  categories: ${Object.entries(CATEGORIES).map(([k, v]) => `${k}${v.on ? '' : ' (off)'}`).join(', ')}
  --keep    a value to leave in (repeatable)
  --strict  also hide every word that may be a name and is not an ordinary English word: close to every name, at
            the cost of hiding more words that are not names (scrub, check, scan, scrub-dir and --stream)
  --show    print what was replaced to stderr
  --surrogates  realistic stand-ins (Maria Thibodeaux becomes Claire Hebert) instead of [PERSON_1]; restore works the same
  --redact  remove values for good: [PERSON], no numbering and no key written. With a .pdf in and --out x.pdf,
            every found word is blacked out and the copy is rebuilt as images only (needs poppler)
  --stream  scrub stdin line by line as it arrives (logs, transcripts); the key is written when the input ends

The key holds the real values: keep it, never send it with the scrubbed text.`;

const argv = process.argv.slice(2);
const cmd = argv.shift();
const opts = { on: [], off: [], keep: [] };
const FLAGS = ['--no-open', '--strict', '--yes', '--no-diag', '--show', '--force', '--surrogates', '--redact', '--stream', '--keep-ids', '--allow-image-pages', '--allow-partial', '--skip-unreadable'];
const pos = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (['--on', '--off', '--keep'].includes(a)) opts[a.slice(2)].push(argv[++i]);
  else if (a.startsWith('--') && !FLAGS.includes(a)) opts[a.slice(2)] = argv[++i];
  else if (FLAGS.includes(a)) opts[a.slice(2)] = true;
  else pos.push(a);
}
const die = (m) => { process.stderr.write(`agent-obf: ${m}\n`); process.exit(1); };
if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') { console.log(HELP); process.exit(0); }

async function input(path) {
  if (!path || path === '-') { const { text, note } = decodeText(readFileSync(0)); return { text, notes: note ? [note] : [] }; }
  if (!existsSync(path)) die(`no such file: ${path}`);
  const { AUDIO } = await import('../src/transcribe.js');
  if (AUDIO.test(path)) {
    const { transcribe } = await import('../src/transcribe.js');
    try {
      return { text: await transcribe(path, { language: opts.language }), notes: ['transcribed on this machine by whisper-base; speech-to-text misspells names it has not heard, so your word list may not match them: read the result'] };
    } catch (e) { die(e.message); }
  }
  if (/\.pdf$/i.test(path) && opts.redact && /\.pdf$/i.test(opts.out ?? '')) {
    const { pdfWords } = await import('../src/pdf-redact.js');
    try { const pdf = pdfWords(path); return { text: pdf.text, pdf, notes: [] }; } catch (e) { die(e.message); }
  }
  if (/\.pdf$/i.test(path)) {
    try {
      return { text: execFileSync('pdftotext', ['-layout', '-enc', 'UTF-8', path, '-'], { encoding: 'utf8', maxBuffer: 1 << 28 }), notes: ['read with pdftotext; check the result for text the PDF holds as images (scans are not read)'] };
    } catch (e) {
      die(e.code === 'ENOENT' ? 'reading a PDF needs pdftotext (brew install poppler)' : `pdftotext failed: ${e.message}`);
    }
  }
  return extract(readFileSync(path), basename(path));
}

const write = (file, text) => (file ? writeFileSync(file, text) : process.stdout.write(text));
// the key (the real values) never goes through a link someone planted: it is written to a new file beside the
// target, readable only by its owner, and renamed over it
const writeKey = (file, text) => {
  if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) die(`${file} is a link; the key is not written through it`);
  writeNew(resolve(file), text);
};
// your own words to replace, from --terms or ~/.config/agent-obf/terms.txt
function termsText() { const f = opts.terms ?? join(homedir(), '.config/agent-obf/terms.txt'); return existsSync(f) ? decodeText(readFileSync(f)).text : ''; }

if (cmd === 'feedback') {
  const { feedbackReport, sendFeedback, FEEDBACK_URL } = await import('../src/feedback.js');
  const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  const diag = opts['no-diag'] ? null : { node: process.version, platform: process.platform, arch: process.arch,
    models: Object.keys(MODELS).filter((m) => hasModel(m)).join(',') || 'none', terms: existsSync(join(homedir(), '.config/agent-obf/terms.txt')) };
  let report;
  try { report = feedbackReport({ surface: 'cli', version, kind: opts.kind ?? 'other', message: pos.join(' '), diag, contact: opts.contact ?? '' }, (t) => scrub(t, { terms: termsText() }).text); } catch (e) { die(e.message); }
  const url = process.env.AGENT_OBF_FEEDBACK_URL || FEEDBACK_URL;
  process.stderr.write(`This is exactly what goes to ${url}:\n\n${JSON.stringify(report, null, 2)}\n\n`);
  if (!opts.yes) {
    if (!process.stdin.isTTY) die('add --yes to send it');
    const { createInterface } = await import('node:readline/promises');
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    const a = await rl.question('Send it? [y/N] '); rl.close();
    if (!/^y/i.test(a)) die('not sent');
  }
  try { await sendFeedback(report, url); } catch (e) { die(e.message); }
  process.stderr.write('Sent. Thank you.\n');
  process.exit(0);
}

if (cmd === 'models') {
  const [sub, name] = pos;
  if (sub === 'list' || !sub) {
    for (const [n, m] of Object.entries(MODELS)) console.log(`${n.padEnd(16)} ${m.repo}@${m.revision.slice(0, 10)}  ${m.license}  ${hasModel(n) ? 'present' : 'not pulled'}`);
    console.log(`folder: ${modelsDir()} (AGENT_OBF_MODELS to change it)`);
  } else if (!MODELS[name]) die(`models ${sub} <name>: one of ${Object.keys(MODELS).join(', ')}`);
  else if (sub === 'pull') { try { await pullModel(name); } catch (e) { die(e.message); } }
  else if (sub === 'verify') {
    const bad = await verifyModel(name);
    if (bad.length) die(`${name}: missing or changed: ${bad.join(', ')}`);
    console.log(`${name}: every file matches its pinned SHA-256`);
  } else die(`unknown: models ${sub}`);
  process.exit(0);
}

if (cmd === 'daemon') {
  // keeps the model detectors loaded; the agent hook starts it on its own, so this is for CLI use and testing
  const { serveDaemon, socketPath } = await import('../src/detect/daemon.js');
  await serveDaemon({ idleMinutes: opts.idle ? +opts.idle : 30 }).catch((e) => die(e.message));
  process.stderr.write(`agent-obf daemon on ${socketPath()} (exits after ${opts.idle ?? 30} idle minutes)\n`);
  await new Promise(() => {}); // runs until idle; nothing below is for the daemon
}

if (cmd === 'restore') {
  if (!opts.key) die('restore needs --key <file>');
  const key = JSON.parse(readFileSync(opts.key, 'utf8'));
  const { text } = pos[0] && pos[0] !== '-' ? { text: readFileSync(pos[0], 'utf8') } : { text: readFileSync(0, 'utf8') };
  const out = key.surrogates ? (await import('../src/surrogate.js')).restoreSurrogates(text, key.surrogates, key) : restore(text, key);
  // the restored answer holds the real values: written as the key is, readable only by its owner
  if (opts.out) writeKey(opts.out, out); else write(null, out);
  process.exit(0);
}

if (cmd === 'table') {
  if (!pos[0]) die('table <data.csv>');
  const { anonymizeTable } = await import('../src/node-table.js');
  const list = (v) => (v ? v.split(',').map((x) => x.trim()).filter(Boolean) : undefined);
  const { csv, report } = anonymizeTable(decodeText(readFileSync(pos[0])).text, { k: +(opts.k ?? 5), quasi: list(opts.quasi), direct: list(opts.direct), keepIds: !!opts['keep-ids'], maxSuppress: opts.suppress != null ? +opts.suppress : 0.05 });
  write(opts.out, csv);
  if (opts.report) writeFileSync(opts.report, JSON.stringify(report, null, 2) + '\n');
  process.stderr.write(`k=${report.achievedK} (asked ${report.k}) · ${report.rowsSuppressed} of ${report.rows} rows suppressed · ${report.cellsGeneralized} cells coarsened\n`
    + `dropped: ${report.directColumns.map((c) => c.column).join(', ') || 'none'} · scrubbed: ${report.scrubbedColumns.join(', ') || 'none'} · coarsened: ${report.quasiColumns.map((c) => `${c.column} (${c.level})`).join(', ') || 'none'}\n${report.warning}\n`);
  process.exit(report.achievedK >= report.k ? 0 : 1);
}

// files under a folder, skipping what is never a document
function walk(root, out = []) {
  for (const name of readdirSync(root)) {
    if (/^(?:\.git|node_modules|\.venv|dist|build|\.next|target|vendor)$/.test(name)) continue;
    const p = join(root, name);
    const st = lstatSync(p);
    if (st.isSymbolicLink()) continue; // a link can lead out of the folder (a scanned pull request's link to the runner's files) or round in a loop
    if (st.isDirectory()) walk(p, out);
    else if (st.size <= 20 * 1024 * 1024) out.push(p);
  }
  return out;
}
const TEXTY = /\.(?:txt|md|csv|tsv|json|jsonl|eml|html?|xml|ya?ml|log|vtt|srt|docx|xlsx|pptx|js|ts|py|rb|go|java|cs|sql|toml)$/i;

if (cmd === 'scan') {
  const files = pos.flatMap((p) => (statSync(p).isDirectory() ? walk(p) : [p])).filter((f) => TEXTY.test(f) && !f.endsWith('.key.json'));
  const results = [], unread = [];
  for (const f of files) {
    let text;
    // a file the gate did not read is never a pass: it is named, and fails the scan unless --skip-unreadable
    try { text = (await extract(readFileSync(f), basename(f))).text; } catch (e) { unread.push(f); process.stderr.write(`could not read ${f}: ${e.message}\n`); continue; }
    const r = scrub(text, { terms: termsText(), strict: !!opts.strict });
    const lineStarts = [0]; for (let i = 0; i < text.length; i++) if (text[i] === '\n') lineStarts.push(i + 1);
    const at = (o) => { let lo = 0, hi = lineStarts.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (lineStarts[m] <= o) lo = m; else hi = m - 1; } return [lo + 1, o - lineStarts[lo] + 1]; };
    for (const s of r.spans) {
      const [line, col] = at(s.start);
      // never print the value itself: its first character and length are enough to find it
      results.push({ file: f, line, col, type: s.type, hint: `${s.text[0]}${'*'.repeat(Math.max(0, Math.min(s.text.length - 1, 12)))}` });
    }
  }
  for (const x of results) console.log(`${x.file}:${x.line}:${x.col}  ${x.type.padEnd(10)} ${x.hint}`);
  if (opts.sarif) {
    const rules = [...new Set(results.map((x) => x.type))];
    writeFileSync(opts.sarif, JSON.stringify({ version: '2.1.0', $schema: 'https://json.schemastore.org/sarif-2.1.0.json', runs: [{
      tool: { driver: { name: 'agent-obf', informationUri: 'https://github.com/thecandylane/agent-obf', rules: rules.map((t) => ({ id: t, shortDescription: { text: `Personal or confidential data: ${t.toLowerCase()}` } })) } },
      results: results.map((x) => ({ ruleId: x.type, level: 'warning', message: { text: `${x.type.toLowerCase()} found (${x.hint})` }, locations: [{ physicalLocation: { artifactLocation: { uri: x.file }, region: { startLine: x.line, startColumn: x.col } } }] })),
    }] }, null, 2));
  }
  process.stderr.write(`${results.length} finding(s) in ${new Set(results.map((x) => x.file)).size} of ${files.length} file(s)${unread.length ? `; ${unread.length} could not be read` : ''}\n`);
  process.exit(results.length ? 1 : unread.length && !opts['skip-unreadable'] ? 2 : 0);
}

if (cmd === 'scrub-dir') {
  const [src0] = pos;
  if (!src0 || !opts.out) die('scrub-dir <folder> --out <folder>');
  // the same folder would overwrite the originals: compared with links resolved (an --out not made yet, through its
  // nearest folder that exists), and neither may hold the other
  const realOf = (p) => { try { return realpathSync(p); } catch { const up = dirname(p); return up === p ? p : join(realOf(up), basename(p)); } };
  const within = (a, b) => { const r = relative(b, a); return r !== '..' && !r.startsWith('..' + sep) && !isAbsolute(r); };
  const [realSrc, realOut] = [realOf(resolve(src0)), realOf(resolve(opts.out))];
  if (within(realOut, realSrc) || within(realSrc, realOut)) die('--out must be outside the folder being scrubbed, and must not hold it');
  const files = walk(src0).filter((f) => TEXTY.test(f));
  let session; const done = [];
  for (const f of files) {
    let ex;
    try { ex = await extract(readFileSync(f), basename(f)); } catch (e) { process.stderr.write(`skipped ${f}: ${e.message}\n`); continue; }
    const r = scrub(ex.text, { terms: termsText(), session, strict: !!opts.strict });
    session = r.session;
    done.push({ f, r, docx: ex.kind === 'docx' });
  }
  const last = done.at(-1)?.r;
  if (!last) die('no readable files');
  let pairs = null, map = null;
  if (opts.surrogates) ({ pairs, map } = (await import('../src/surrogate.js')).surrogates({ ...last, text: '' }, { seed: resolve(src0) }));
  const corpus = [];
  for (const { f, r, docx } of done) {
    const rel = relative(src0, f);
    let text = r.text;
    if (map) text = text.replace(/\[([A-Z][A-Z_]*?_\d+)\]/g, (m, id) => map[id] ?? m);
    const dest = join(opts.out, docx && !map ? rel : `${rel}.txt`);
    // a folder inside --out that is a link would carry the copy out of it; a link at the copy's name is replaced
    if (!within(realOf(dirname(resolve(dest))), realOut)) die(`${rel} would be written through a link out of --out; stopped there`);
    mkdirSync(dirname(dest), { recursive: true });
    writeNew(dest, docx && !map ? await (await import('../src/docx-write.js')).scrubDocx(readFileSync(f), r) : text, 0o666);
    if (opts.jsonl) corpus.push(JSON.stringify({ file: rel, text }));
  }
  if (opts.jsonl) writeFileSync(opts.jsonl, corpus.join('\n') + '\n');
  const keyFile = opts.key ?? `${resolve(opts.out)}.key.json`;
  writeKey(keyFile, JSON.stringify({ ...last.key, ...(pairs ? { surrogates: pairs } : {}) }, null, 1) + '\n');
  process.stderr.write(`scrubbed ${done.length} file(s) into ${opts.out}; ${Object.keys(last.key.map).length} value(s) across them\nkey: ${keyFile} (outside the output folder; keep it, never send it)\n`);
  process.exit(0);
}

if (!['scrub', 'check', 'review'].includes(cmd)) die(`unknown command: ${cmd} (agent-obf --help)`);
const src = pos[0] ?? '-';
if (opts.stream) {
  // logs and transcripts: one line at a time, one session, written as it arrives
  if (!opts.key && !opts.redact) die('--stream needs --key <file> for the key (or --redact)');
  const { createInterface } = await import('node:readline');
  let session;
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    const r = scrub(line, { terms: termsText(), categories: Object.fromEntries([...opts.on.map((c) => [c, true]), ...opts.off.map((c) => [c, false])]), session, strict: !!opts.strict });
    session = r.session;
    process.stdout.write((opts.redact ? r.text.replace(/\[([A-Z][A-Z_]*?)_\d+\]/g, '[$1]') : r.text) + '\n');
    if (!opts.redact) writeKey(opts.key, JSON.stringify(r.key) + '\n');
  }
  process.exit(0);
}
const reviewing = cmd === 'review';
if (reviewing) {
  if (src === '-') die('review needs a file');
}
// the models already here, unless --detectors names others (or none)
opts.detectors ??= ['gliner-pii', 'privacy-filter'].filter((m) => hasModel(m)).join(',');
if (opts.detectors === 'none') opts.detectors = '';
if (reviewing && !opts.detectors) process.stderr.write('no local model reads this, so the rules work alone and will list little to check (agent-obf models pull gliner-pii)\n');
const { text, notes = [], pdf, kind } = await input(src);
const termsFile = opts.terms ?? join(homedir(), '.config/agent-obf/terms.txt');
const terms = existsSync(termsFile) ? decodeText(readFileSync(termsFile)).text : opts.terms && !reviewing ? die(`no such file: ${opts.terms}`) : '';
const categories = {};
for (const c of opts.on) categories[c] = true;
for (const c of opts.off) categories[c] = false;
for (const c of Object.keys(categories)) if (!CATEGORIES[c]) die(`unknown category: ${c}`);

let found = [];
if (opts.model) {
  process.stderr.write(`asking ${opts.model} at ${opts.ollama ?? 'http://127.0.0.1:11434'}…\n`);
  try {
    found = await findWithModel(text, { model: opts.model, url: opts.ollama, timeout: opts['model-timeout'] ? +opts['model-timeout'] * 1000 : undefined });
  } catch (e) {
    die(`the local model failed, nothing was written: ${e.message}`);
  }
  // a piece the model failed on was checked by the rules alone: less than was asked for
  if (found.skipped) {
    const m = `the local model failed on ${found.skipped} piece(s) of the text, so the rules alone checked them`;
    if (!opts['allow-partial']) die(`${m}; nothing was written (--allow-partial writes it anyway)`);
    process.stderr.write(`warning: ${m}\n`);
  }
}
if (opts.detectors) {
  process.stderr.write(`reading it with ${opts.detectors.replaceAll(',', ' and ')}…\n`);
  // a running daemon (agent-obf daemon) answers at once; otherwise the models load here for this run
  const { findWith } = await import('../src/detect/daemon.js');
  const more = await findWith(opts.detectors.split(',').filter(Boolean), text).catch((e) => die(`a model detector failed, nothing was written: ${e.message} (--detectors none: the rules alone)`));
  if (more.failed.length) die(`a model detector failed, nothing was written: ${more.failed.join('; ')} (--detectors none: the rules alone)`);
  found = [...found, ...more];
}
if (reviewing) {
  const keyFile = resolve(opts.key ?? `${src}.key.json`);
  if (existsSync(keyFile) && !opts.force) die(`${keyFile} exists; pass --force to replace it (the old key can't restore answers after that), or --key to name another`);
  const { serveReview, wordSaver } = await import('../src/review-server.js');
  const { url, close } = await serveReview({
    doc: { name: basename(src), text, found, terms: parseTermList(terms), termsName: basename(termsFile), categories, strict: !!opts.strict, keep: opts.keep },
    bytes: kind === 'docx' ? readFileSync(src) : null,
    saveWords: wordSaver(resolve(termsFile)),
    saveKey: (key) => writeKey(keyFile, JSON.stringify(key, null, 1) + '\n'),
  });
  // the address opens the document, and every user of the machine can read a command line: the browser is handed a
  // private file that leads there instead
  const dir = mkdtempSync(join(tmpdir(), 'agent-obf-')), lead = join(dir, 'open.html');
  const stop = async () => { rmSync(dir, { recursive: true, force: true }); await close(); process.exit(0); };
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, stop);
  if (!opts['no-open']) {
    writeFileSync(lead, `<!doctype html><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=${url}">`, { mode: 0o600 });
    const [c, ...a] = process.platform === 'darwin' ? ['open', lead] : process.platform === 'win32' ? ['cmd', '/c', 'start', '', lead] : ['xdg-open', lead];
    spawn(c, a, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  }
  process.stderr.write([...notes.map((n) => `note: ${n}`), `reviewing ${basename(src)} at ${url}`, `words you hide or leave in are saved in ${termsFile}`,
    `the key is written to ${keyFile} when you copy or download`, 'press Ctrl-C here when you are done'].join('\n') + '\n');
  await new Promise(() => {}); // the server runs until then
}
const r = scrub(text, { terms, categories, found, keep: opts.keep, strict: !!opts.strict });

const summary = Object.entries(r.counts).map(([t, n]) => `${n} ${t.toLowerCase()}`).join(', ') || 'nothing';
const lines = [`replaced: ${summary}`];
if (r.gate.length) lines.push(`the leak check found ${r.gate.length} more mention(s) and replaced them`);
if (r.residual.length) lines.push(`still looks identifying (left in; check it): ${r.residual.slice(0, 25).map((x) => JSON.stringify(x.text)).join(', ')}${r.residual.length > 25 ? ` and ${r.residual.length - 25} more` : ''}`);
if (r.left.length) lines.push(`left in, as you chose (--keep, or "= KEEP" in ${termsFile}): ${r.left.slice(0, 25).map((x) => JSON.stringify(x)).join(', ')}${r.left.length > 25 ? ` and ${r.left.length - 25} more` : ''}`);
for (const n of notes) lines.push(`note: ${n}`);

if (opts.redact) {
  // for good: typed markers, no numbers to link mentions, and no key
  const red = { ...r, entities: r.entities.map((e) => ({ ...e, id: e.type })) };
  if (pdf) {
    const { redactPdf } = await import('../src/pdf-redact.js');
    let res;
    try { res = redactPdf(src, pdf, r, { dpi: opts.dpi ? +opts.dpi : 150, allowImagePages: !!opts['allow-image-pages'] }); } catch (e) { die(e.message); }
    writeFileSync(opts.out, res.pdf);
    process.stderr.write(`redacted: ${summary}; ${res.boxes} word(s) blacked out on ${res.pages} page(s); the copy is images only, with no text, metadata or attachments\n`
      + (res.imagePages.length ? `pages with no readable text, NOT checked: ${res.imagePages.join(', ')}\n` : '')
      + `text drawn as images (scans, logos, signatures) is not read: look over the copy before it goes out\n`);
    process.exit(0);
  }
  if (opts.out && /\.docx$/i.test(opts.out)) {
    const { scrubDocx } = await import('../src/docx-write.js');
    writeFileSync(opts.out, await scrubDocx(readFileSync(src), red).catch((e) => die(e.message)));
  } else write(opts.out, r.text.replace(/\[([A-Z][A-Z_]*?)_\d+\]/g, '[$1]') + '\n');
  process.stderr.write(`redacted: ${summary}; no key was written\n`);
  process.exit(0);
}
if (opts.surrogates) {
  const { surrogates } = await import('../src/surrogate.js');
  const sg = surrogates(r, { seed: src });
  r.text = sg.text;
  r.key = { ...r.key, surrogates: sg.pairs };
}

if (cmd === 'check') {
  for (const e of r.entities) console.log(`${e.id.padEnd(14)} ${e.values.join(' | ')}`);
  process.stderr.write(lines.join('\n') + '\n');
  process.exit(0);
}

const keyFile = opts.key ?? (src === '-' ? null : `${src}.key.json`);
if (!keyFile) die('scrubbing stdin needs --key <file> for the key');
if (existsSync(keyFile) && !opts.force) die(`${keyFile} exists; pass --force to replace it (the old key can't restore answers after that)`);
if (opts.out && /\.docx$/i.test(opts.out)) {
  // an edited copy: the same Word file with every value replaced in place, formatting kept
  if (!/\.docx$/i.test(src)) die('--out .docx needs a .docx to start from');
  const { scrubDocx } = await import('../src/docx-write.js');
  const bytes = await scrubDocx(readFileSync(src), r).catch((e) => die(e.message));
  writeKey(keyFile, JSON.stringify(r.key, null, 1) + '\n');
  writeFileSync(opts.out, bytes);
  lines.push(`wrote ${opts.out}: the same document, values replaced in place; tracked changes accepted, authors and company cleared`);
} else {
  writeKey(keyFile, JSON.stringify(r.key, null, 1) + '\n');
  write(opts.out, r.text.endsWith('\n') ? r.text : r.text + '\n');
}
if (opts.show) for (const e of r.entities) lines.push(`  ${e.id.padEnd(14)} ${e.values.join(' | ')}`);
lines.push(`key: ${keyFile} (keep it; never send it with the text)`);
process.stderr.write(lines.join('\n') + '\n');
