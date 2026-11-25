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

export const MODELS = {
  'privacy-filter': {
    repo: 'openai/privacy-filter',
    revision: '7ffa9a043d54d1be65afb281eddf0ffbe629385b',
    license: 'Apache-2.0',
    dtype: 'q4',
    files: {
      'config.json': 'b2b26a4a4a000639ad30b0c264adbefe365bdb567fbd7bb27303b8c438375bd1',
      'tokenizer.json': '0614fe83cadab421296e664e1f48f4261fa8fef6e03e63bb75c20f38e37d07d3',
      'tokenizer_config.json': '6c14af9ce1a284d3c3c5146b26efe4cd589c68e1dd4e9d94455606ec911ba774',
      'onnx/model_q4.onnx': '8f7dee8b46d096f052b359375dfba5d983cc4d18c44a783bf548615c472f8dea',
      'onnx/model_q4.onnx_data': 'f30998e28c71c5374cc7e8b7de8f0f83e981592c0c2d652d2ad4928454dbb496',
    },
    // its eight classes; it has no organization class. Dates are left to the rules and the policy.
    types: { private_person: 'PERSON', private_address: 'ADDRESS', private_email: 'EMAIL', private_phone: 'PHONE', private_url: 'URL', account_number: 'ACCOUNT', secret: 'SECRET' },
  },
  'gliner-pii': {
    kind: 'gliner',
    repo: 'knowledgator/gliner-pii-base-v1.0',
    revision: '61726e0ad791dcab3e29339bbec3ad42ded65641',
    license: 'Apache-2.0',
    files: {
      'tokenizer.json': 'ee028763434d18611c1c36356ea1d050e90a9fa94ede57fac48b39f85f818ad1',
      'tokenizer_config.json': '3ec8a90d8758fbc56d50831990c3a3a65660f020c5b06534adf43b04091ffa9e',
      'special_tokens_map.json': 'b2f1b2f15f29a6b6d9d6ea4eca1675d2c231a71477f151d48f79cc83a625ba21',
      'added_tokens.json': 'c358eb74586ab438484d8acf4534f67283b33041bc5ffee6b20a4a075cdc3cd6',
      'onnx/model_quint8.onnx': '0514c8fd86d0513ce5351a3267f132b57d5bcd8f99a90d43cde1228092881d19',
    },
    // labels are asked for at run time; these are what the rules miss most
    types: { name: 'PERSON', organization: 'ORG', 'case number': 'ID', username: 'HANDLE', 'employee id': 'ID', 'account number': 'ACCOUNT', 'location address': 'ADDRESS' },
  },
  // not a detector: speech to text for recordings (src/transcribe.js), so a meeting can be scrubbed like any text
  'whisper-base': {
    kind: 'asr',
    repo: 'onnx-community/whisper-base',
    revision: '27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c',
    license: 'Apache-2.0',
    dtype: 'q8',
    files: {
      'config.json': 'f4d0608f7d918166da7edb3e188de5ef1bfe70d9802e785d271fd88111e9cf4b',
      'generation_config.json': '61070cf8de25b1e9256e8e102ded49d8d24a8369ed36ef84fdf21549e68125a0',
      'preprocessor_config.json': 'a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d',
      'tokenizer.json': '27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566',
      'tokenizer_config.json': '2e036e4dbacfdeb7242c7d4ec4149f4a16e86026048f94d1637e3a8ee9c6a573',
      'onnx/encoder_model_quantized.onnx': '5862993336bf33acd23736071aae2b32261d3b1b2f37780194460d4ef974dd46',
      'onnx/decoder_model_merged_quantized.onnx': 'fa3ef9902734ce5ae6f9ef2bdb2ba9a6c4b5785b09f4f420ce036573dc9d090b',
    },
  },
};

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

/** Load one model detector from the models folder. Returns async (text) => found. */
export async function loadDetector(name, { dir = modelsDir(), minScore = 0.5 } = {}) {
  const spec = MODELS[name];
  if (!spec) throw new Error(`unknown model detector ${name}; known: ${Object.keys(MODELS).join(', ')}`);
  if (spec.kind === 'asr') throw new Error(`${name} turns speech into text; it is not a detector`);
  if (!hasModel(name, dir)) throw new Error(`${name} is not in ${dir}; run: agent-obf models pull ${name}`);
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
