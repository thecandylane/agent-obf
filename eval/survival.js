#!/usr/bin/env node
// Do placeholders survive a model? Scrubbed dev documents go to a local model (Ollama) with ordinary tasks; each
// answer is restored, and whatever still looks like a placeholder afterwards is a failure the reader would see.
// Two arms: placeholders ([PERSON_1]) and surrogates (realistic stand-in names). Dev split only; nothing leaves the
// machine.
//
//   node eval/survival.js [--model qwen3:8b] [--n 40] [--sets nemotron_us_600,privacybench_gen] [--json out.json]
import { readFileSync, writeFileSync } from 'node:fs';
import { scrub, restore } from '../src/node.js';
import { surrogates, restoreSurrogates } from '../src/surrogate.js';
import { wilson } from './score.js';

const args = process.argv.slice(2);
const opt = (name, d) => { const i = args.indexOf(name); return i === -1 ? d : args[i + 1]; };
const model = opt('--model', 'qwen3:8b');
const n = +opt('--n', 40);
const sets = opt('--sets', 'nemotron_us_600,privacybench_gen').split(',');
const url = opt('--ollama', 'http://127.0.0.1:11434');
const TASKS = {
  summary: 'Summarize this document in three or four sentences.',
  reply: 'Write a short, polite reply to this, from the recipient.',
};
const PLACEHOLDER = /\[?\b([A-Za-z][A-Za-z_]*?)[ _-](\d+)\b\]?/g;

async function ask(prompt) {
  const res = await fetch(`${url}/api/chat`, { method: 'POST', body: JSON.stringify({ model, stream: false, think: false, options: { temperature: 0, num_predict: 400 }, messages: [{ role: 'user', content: prompt }] }) });
  if (!res.ok) throw new Error(`ollama ${res.status}`);
  return (await res.json()).message.content;
}

const docs = sets.flatMap((s) => readFileSync(new URL(`./data/dev/${s}.jsonl`, import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).slice(0, Math.ceil(n / sets.length)));
const rows = [];
for (const [i, d] of docs.entries()) {
  const text = d.text.slice(0, 3000);
  const r = scrub(text);
  if (!Object.keys(r.key.map).length) continue;
  const sg = surrogates(r, { seed: d.id });
  for (const [task, instruction] of Object.entries(TASKS)) {
    // placeholders
    const a = await ask(`${instruction}\n\n${r.text}`);
    const ids = new Set(Object.keys(r.key.map));
    const used = [...a.matchAll(PLACEHOLDER)].map((m) => ({ raw: m[0], id: `${m[1].toUpperCase()}_${m[2]}` }));
    const restored = restore(a, r.key);
    const left = [...restored.matchAll(/\[[A-Z][A-Z_]*_\d+\]/g)].map((m) => m[0]);
    rows.push({ arm: 'placeholders', task, doc: d.id, used: used.filter((u) => ids.has(u.id)).length, variant: used.filter((u) => ids.has(u.id) && u.raw !== `[${u.id}]`).length,
      invented: used.filter((u) => !ids.has(u.id) && /^\[/.test(u.raw)).length, unrestored: left.length, clean: left.length === 0 });
    // surrogates: a stand-in still in the restored answer is a failure
    const b = await ask(`${instruction}\n\n${sg.text}`);
    const back = restoreSurrogates(b, sg.pairs, r.key);
    const fakes = sg.pairs.map(([f]) => f).filter((f) => new RegExp(`(?<![\\p{L}\\p{N}])${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u').test(back));
    rows.push({ arm: 'surrogates', task, doc: d.id, unrestored: fakes.length, clean: fakes.length === 0 });
  }
  process.stderr.write(`\r${i + 1}/${docs.length}`);
}
process.stderr.write('\n');
const summary = {};
for (const arm of ['placeholders', 'surrogates']) {
  const x = rows.filter((r) => r.arm === arm);
  const k = x.filter((r) => r.clean).length;
  summary[arm] = { answers: x.length, fullyRestored: k / x.length, ci: wilson(k, x.length),
    ...(arm === 'placeholders' ? { withVariantForms: x.filter((r) => r.variant).length / x.length, withInventedIds: x.filter((r) => r.invented).length / x.length } : {}) };
}
console.log(`placeholder survival · ${model} · ${rows.length / 2} answers per arm (dev: ${sets.join(', ')})\n`);
for (const [arm, s] of Object.entries(summary)) {
  console.log(`${arm.padEnd(13)} fully restored ${(100 * s.fullyRestored).toFixed(1)}% [${(100 * s.ci[0]).toFixed(1)}–${(100 * s.ci[1]).toFixed(1)}]`
    + (s.withVariantForms != null ? `   rewritten forms (Person 1, PERSON_1) ${(100 * s.withVariantForms).toFixed(1)}%   invented ids ${(100 * s.withInventedIds).toFixed(1)}%` : ''));
}
const out = opt('--json');
if (out) writeFileSync(out, JSON.stringify({ model, at: new Date().toISOString(), summary, rows }, null, 1));
