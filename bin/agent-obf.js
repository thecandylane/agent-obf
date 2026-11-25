#!/usr/bin/env node
// agent-obf: scrub a document before an AI model sees it, and put the real values back into the answer.
// Nothing leaves this machine except, if you ask for it, a request to the Ollama URL you give (--model).
import { readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join, basename } from 'node:path';
import { scrub, restore, CATEGORIES } from '../src/node.js';
import { extract } from '../src/docs.js';
import { findWithModel } from '../src/llm.js';
import { MODELS, modelsDir, pullModel, verifyModel, hasModel } from '../src/detect/models.js';

const HELP = `agent-obf: replace what identifies people and organizations with placeholders, locally.

  agent-obf scrub <file|->  [--out file|copy.docx] [--key file] [--terms file] [--detectors list] [--model name] [--ollama url]
                            [--on category] [--off category] [--keep value] [--show]
  agent-obf restore <file|-> --key file [--out file]
  agent-obf check <file|->   what would be replaced, as a list; writes nothing
  agent-obf models list|pull <name>|verify <name>
                             local model detectors: download pinned weights (checked by SHA-256), or check them

  Files: .txt .md .csv .json .eml .html, .docx .xlsx .pptx (with their author, company, comments and tracked changes),
  and .pdf through pdftotext (poppler) if it is installed.

  --terms   your own words to replace, one a line, "Teche Consulting = ORG" to name the type
            (default: ~/.config/agent-obf/terms.txt when it exists)
  --detectors  local model detectors to run as well, comma-separated: ${Object.keys(MODELS).join(', ')}
            (each runs in its own thread; weights come from \`agent-obf models pull\`, never from the network)
  --model   also ask a local LLM (Ollama) what else identifies someone, e.g. qwen3:8b
  --ollama  Ollama's URL (default http://127.0.0.1:11434); only point it at a machine you trust
  --key     where the key (placeholder → real value) is written; default <file>.key.json, readable only by you
  --on/--off  categories: ${Object.entries(CATEGORIES).map(([k, v]) => `${k}${v.on ? '' : ' (off)'}`).join(', ')}
  --keep    a value to leave in (repeatable)
  --show    print what was replaced to stderr

The key holds the real values: keep it, never send it with the scrubbed text.`;

const argv = process.argv.slice(2);
const cmd = argv.shift();
const opts = { on: [], off: [], keep: [] };
const pos = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (['--on', '--off', '--keep'].includes(a)) opts[a.slice(2)].push(argv[++i]);
  else if (a.startsWith('--') && !['--show', '--force'].includes(a)) opts[a.slice(2)] = argv[++i];
  else if (a === '--show' || a === '--force') opts[a.slice(2)] = true;
  else pos.push(a);
}
const die = (m) => { process.stderr.write(`agent-obf: ${m}\n`); process.exit(1); };
if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') { console.log(HELP); process.exit(0); }

async function input(path) {
  if (!path || path === '-') return { text: readFileSync(0, 'utf8'), notes: [] };
  if (!existsSync(path)) die(`no such file: ${path}`);
  if (/\.pdf$/i.test(path)) {
    try {
      return { text: execFileSync('pdftotext', ['-layout', '-enc', 'UTF-8', path, '-'], { encoding: 'utf8', maxBuffer: 1 << 28 }), notes: ['read with pdftotext; check the result for text the PDF holds as images (scans are not read)'] };
    } catch (e) {
      die(e.code === 'ENOENT' ? 'reading a PDF needs pdftotext (brew install poppler)' : `pdftotext failed: ${e.message}`);
    }
  }
  return extract(readFileSync(path), basename(path));
}

const write = (file, text, mode) => {
  if (file) {
    writeFileSync(file, text, { mode });
    if (mode) chmodSync(file, mode);
  } else process.stdout.write(text);
};

if (cmd === 'models') {
  const [sub, name] = pos;
  if (sub === 'list' || !sub) {
    for (const [n, m] of Object.entries(MODELS)) console.log(`${n.padEnd(16)} ${m.repo}@${m.revision.slice(0, 10)}  ${m.license}  ${hasModel(n) ? 'present' : 'not pulled'}`);
    console.log(`folder: ${modelsDir()} (AGENT_OBF_MODELS to change it)`);
  } else if (!MODELS[name]) die(`models ${sub} <name>: one of ${Object.keys(MODELS).join(', ')}`);
  else if (sub === 'pull') await pullModel(name);
  else if (sub === 'verify') {
    const bad = await verifyModel(name);
    if (bad.length) die(`${name}: missing or changed: ${bad.join(', ')}`);
    console.log(`${name}: every file matches its pinned SHA-256`);
  } else die(`unknown: models ${sub}`);
  process.exit(0);
}

if (cmd === 'restore') {
  if (!opts.key) die('restore needs --key <file>');
  const key = JSON.parse(readFileSync(opts.key, 'utf8'));
  const { text } = pos[0] && pos[0] !== '-' ? { text: readFileSync(pos[0], 'utf8') } : { text: readFileSync(0, 'utf8') };
  write(opts.out, restore(text, key));
  process.exit(0);
}

if (cmd !== 'scrub' && cmd !== 'check') die(`unknown command: ${cmd} (agent-obf --help)`);
const src = pos[0] ?? '-';
const { text, notes = [] } = await input(src);
const termsFile = opts.terms ?? join(homedir(), '.config/agent-obf/terms.txt');
const terms = existsSync(termsFile) ? readFileSync(termsFile, 'utf8') : opts.terms ? die(`no such file: ${opts.terms}`) : '';
const categories = {};
for (const c of opts.on) categories[c] = true;
for (const c of opts.off) categories[c] = false;
for (const c of Object.keys(categories)) if (!CATEGORIES[c]) die(`unknown category: ${c}`);

let found = [];
if (opts.model) {
  process.stderr.write(`asking ${opts.model} at ${opts.ollama ?? 'http://127.0.0.1:11434'}…\n`);
  try {
    found = await findWithModel(text, { model: opts.model, url: opts.ollama });
  } catch (e) {
    die(`the local model failed, nothing was written: ${e.message}`);
  }
}
if (opts.detectors) {
  const { createPool } = await import('../src/detect/pool.js');
  const pool = await createPool(opts.detectors.split(',').filter(Boolean)).catch((e) => die(`a model detector failed to load, nothing was written: ${e.message}`));
  const more = await pool.find(text);
  await pool.close();
  if (more.failed.length) die(`a model detector failed, nothing was written: ${more.failed.join('; ')}`);
  found = [...found, ...more];
}
const r = scrub(text, { terms, categories, found, keep: opts.keep });

const summary = Object.entries(r.counts).map(([t, n]) => `${n} ${t.toLowerCase()}`).join(', ') || 'nothing';
const lines = [`replaced: ${summary}`];
if (r.gate.length) lines.push(`the leak check found ${r.gate.length} more mention(s) and replaced them`);
if (r.residual.length) lines.push(`still looks identifying (left in; check it): ${r.residual.slice(0, 10).map((x) => JSON.stringify(x.text)).join(', ')}`);
for (const n of notes) lines.push(`note: ${n}`);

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
  write(keyFile, JSON.stringify(r.key, null, 1) + '\n', 0o600);
  writeFileSync(opts.out, bytes);
  lines.push(`wrote ${opts.out}: the same document, values replaced in place; tracked changes accepted, authors and company cleared`);
} else {
  write(keyFile, JSON.stringify(r.key, null, 1) + '\n', 0o600);
  write(opts.out, r.text.endsWith('\n') ? r.text : r.text + '\n');
}
if (opts.show) for (const e of r.entities) lines.push(`  ${e.id.padEnd(14)} ${e.values.join(' | ')}`);
lines.push(`key: ${keyFile} (keep it; never send it with the text)`);
process.stderr.write(lines.join('\n') + '\n');
