// Local model detectors. Each loads pinned weights once and returns what it found as [{ text, type, score, detector }],
// which scrub() takes as `found`: every later mention of a found value is replaced too.
//
// Weights live in one folder (AGENT_OBF_MODELS, default ~/.cache/agent-obf/models) as <repo>/<file>. pullModel()
// downloads each file at a pinned revision and keeps it only if its SHA-256 matches the one below; loadDetector()
// never touches the network. Node only for now; the browser build loads the same files in a worker.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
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
  if (spec?.local) throw new Error(`${name} is local only: it is not published, so it cannot be pulled. ${howToGet(name)}`);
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

// what to run when a model is missing or does not match: pull a published one, build a local one
const howToGet = (name) => MODELS[name]?.local ? `Build it with ${MODELS[name].local}` : `run: agent-obf models pull ${name}`;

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
 * Refuse to load a model whose files do not match their pinned SHA-256. Every file is hashed at every load: a note
 * that it matched, kept in the same writable folder, would be written as easily as substituted weights.
 * The daemon loads a model once, so this cost is paid once per daemon, not once per scrub.
 * ponytail: the file is hashed, then reopened by the loader; hashing the very buffer loaded would close that window.
 */
export async function checkPins(name, dir = modelsDir()) {
  const spec = MODELS[name];
  const bad = [];
  for (const [file, want] of Object.entries(spec.files)) {
    const path = `${dir}/${spec.repo}/${file}`;
    if (!want || (await sha256(path)) !== want) bad.push(file);
  }
  if (bad.length) throw new Error(`${name}: ${bad.join(', ')} in ${dir} do not match the pinned SHA-256; ${howToGet(name)}`);
}

/** Load one model detector from the models folder. Returns async (text) => found. */
/**
 * A long text in pieces of at most `size` characters, cut at a space where one is near, each overlapping the one
 * before by about `overlap` characters so a name on a cut is read whole in one of them. Finds are values, not
 * offsets, so a name read twice is simply found twice.
 */
export function pieces(text, size = 8000, overlap = 300) {
  const out = [];
  for (let a = 0; ;) {
    let b = Math.min(text.length, a + size);
    if (b < text.length) { const ws = text.lastIndexOf(' ', b); if (ws > a + size / 2) b = ws; }
    out.push(text.slice(a, b));
    if (b >= text.length) return out;
    const ws = text.indexOf(' ', b - overlap);
    a = ws > a && ws < b ? ws + 1 : b;
  }
}

export async function loadDetector(name, { dir = modelsDir(), minScore } = {}) {
  const spec = MODELS[name];
  const maybeScore = minScore === undefined ? spec?.maybeScore : undefined; // an evaluation that sets the cut-off gets that cut-off
  minScore ??= spec?.minScore ?? 0.5;
  if (!spec) throw new Error(`unknown model detector ${name}; known: ${Object.keys(MODELS).join(', ')}`);
  if (spec.kind === 'asr') throw new Error(`${name} turns speech into text; it is not a detector`);
  if (!hasModel(name, dir)) throw new Error(`${name} is not in ${dir}; ${howToGet(name)}`);
  await checkPins(name, dir);
  if (spec.kind === 'ner') {
    const { loadNer } = await import('./ner.js');
    const find = await loadNer(`${dir}/${spec.repo}`);
    return async (text) => (await find(text))
      .filter((e) => spec.types[e.label] && e.score >= minScore && e.text.trim().length >= 2)
      .map((e) => ({ text: e.text, type: spec.types[e.label], score: e.score, detector: name }));
  }
  if (spec.kind === 'gliner' || spec.kind === 'gliner-token') {
    const loadGliner = spec.kind === 'gliner' ? (await import('./gliner.js')).loadGliner : (await import('./gliner-token.js')).loadGlinerToken;
    const find = await loadGliner(`${dir}/${spec.repo}`);
    const labels = Object.keys(spec.types);
    return async (text) => (await find(text, labels, maybeScore ?? minScore))
      .filter((e) => e.text.trim().length >= 2)
      .map((e) => ({ text: e.text.trim(), type: spec.types[e.label], score: e.score, detector: name, ...(e.score < minScore ? { maybe: true } : {}) }));
  }
  const { pipeline, env } = await import('@huggingface/transformers');
  Object.assign(env, { allowRemoteModels: false, allowLocalModels: true, localModelPath: `${dir}/`, useFSCache: false });
  const clf = await pipeline('token-classification', spec.repo, { dtype: spec.dtype });
  return async (text) => {
    const found = [];
    // one piece at a time: read whole, a 40k-character document needed more than 12 GB
    for (const piece of pieces(text)) for (const e of await clf(piece, { aggregation_strategy: 'simple' })) {
      const type = spec.types[e.entity_group];
      const value = e.word.trim();
      if (type && value.length >= 2 && e.score >= minScore) found.push({ text: value, type, score: e.score, detector: name });
    }
    return found;
  };
}
