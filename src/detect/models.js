// Local model detectors. Each loads pinned weights once and returns what it found as [{ text, type, score, detector }],
// which scrub() takes as `found`: every later mention of a found value is replaced too.
//
// Weights live in one folder (AGENT_OBF_MODELS, default ~/.cache/agent-obf/models) as <repo>/<file>. pullModel()
// downloads each file at a pinned revision and keeps it only if its SHA-256 matches the one below; loadDetector()
// never touches the network. Node only for now; the browser build loads the same files in a worker.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline as pump } from 'node:stream/promises';

import { MODELS } from './registry.js';
export { MODELS };

export const modelsDir = () => process.env.AGENT_OBF_MODELS ?? `${process.env.HOME}/.cache/agent-obf/models`;

async function sha256(path) {
  const h = createHash('sha256');
  await pump(createReadStream(path), h);
  return h.digest('hex');
}

/** Download a model's pinned files into the models folder, keeping each only if its SHA-256 matches. */
export async function pullModel(name, { dir = modelsDir(), log = console.error } = {}) {
  const spec = MODELS[name];
  for (const [file, want] of Object.entries(spec.files)) {
    const path = `${dir}/${spec.repo}/${file}`;
    if (existsSync(path) && (want === null || (await sha256(path)) === want)) continue;
    mkdirSync(dirname(path), { recursive: true });
    const url = `https://huggingface.co/${spec.repo}/resolve/${spec.revision}/${file}`;
    log(`fetching ${url}`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    await pump(Readable.fromWeb(res.body), createWriteStream(`${path}.part`));
    const got = await sha256(`${path}.part`);
    if (want === null) log(`  ${file} sha256 ${got} (pin this)`);
    else if (got !== want) { unlinkSync(`${path}.part`); throw new Error(`${spec.repo}/${file}: SHA-256 ${got}, expected ${want}`); }
    renameSync(`${path}.part`, path);
  }
}

/** Every pinned file present with its pinned size? (A full hash check is pullModel's or verifyModel's job.) */
export function hasModel(name, dir = modelsDir()) {
  const spec = MODELS[name];
  return Object.keys(spec.files).every((f) => existsSync(`${dir}/${spec.repo}/${f}`) && statSync(`${dir}/${spec.repo}/${f}`).size > 0);
}

export async function verifyModel(name, dir = modelsDir()) {
  const spec = MODELS[name];
  const bad = [];
  for (const [file, want] of Object.entries(spec.files)) {
    const path = `${dir}/${spec.repo}/${file}`;
    if (!existsSync(path) || (await sha256(path)) !== want) bad.push(file);
  }
  return bad;
}

/**
 * Refuse to load a model whose files do not match their pinned SHA-256. A file that matched is remembered beside it
 * (<file>.verified: its size, mtime and pin), so a gigabyte is hashed again only when it changes.
 * ponytail: the file is hashed, then reopened by the loader; hashing the very buffer loaded would close that window.
 */
export async function checkPins(name, dir = modelsDir()) {
  const spec = MODELS[name];
  const bad = [];
  for (const [file, want] of Object.entries(spec.files)) {
    const path = `${dir}/${spec.repo}/${file}`;
    const st = statSync(path);
    const mark = `${st.size}:${st.mtimeMs}:${want}`;
    try { if (readFileSync(`${path}.verified`, 'utf8') === mark) continue; } catch {}
    if (!want || (await sha256(path)) !== want) { bad.push(file); continue; }
    try { writeFileSync(`${path}.verified`, mark); } catch {} // a read-only models folder is hashed at every load instead
  }
  if (bad.length) throw new Error(`${name}: ${bad.join(', ')} in ${dir} do not match the pinned SHA-256; run: agent-obf models pull ${name}`);
}

/** Load one model detector from the models folder. Returns async (text) => found. */
export async function loadDetector(name, { dir = modelsDir(), minScore } = {}) {
  const spec = MODELS[name];
  minScore ??= spec?.minScore ?? 0.5;
  if (!spec) throw new Error(`unknown model detector ${name}; known: ${Object.keys(MODELS).join(', ')}`);
  if (spec.kind === 'asr') throw new Error(`${name} turns speech into text; it is not a detector`);
  if (!hasModel(name, dir)) throw new Error(`${name} is not in ${dir}; run: agent-obf models pull ${name}`);
  await checkPins(name, dir);
  if (spec.kind === 'gliner') {
    const { loadGliner } = await import('./gliner.js');
    const find = await loadGliner(`${dir}/${spec.repo}`);
    const labels = Object.keys(spec.types);
    return async (text) => (await find(text, labels, minScore))
      .filter((e) => e.text.trim().length >= 2)
      .map((e) => ({ text: e.text.trim(), type: spec.types[e.label], score: e.score, detector: name }));
  }
  const { pipeline, env } = await import('@huggingface/transformers');
  Object.assign(env, { allowRemoteModels: false, allowLocalModels: true, localModelPath: `${dir}/`, useFSCache: false });
  const clf = await pipeline('token-classification', spec.repo, { dtype: spec.dtype });
  return async (text) => {
    const out = await clf(text, { aggregation_strategy: 'simple' });
    const found = [];
    for (const e of out) {
      const type = spec.types[e.entity_group];
      const value = e.word.trim();
      if (type && value.length >= 2 && e.score >= minScore) found.push({ text: value, type, score: e.score, detector: name });
    }
    return found;
  };
}
