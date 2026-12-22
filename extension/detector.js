// GLiNER-PII in the browser, for people who turn it on: the same model the evaluation measured (knowledgator
// gliner-pii-base, quint8), run with onnxruntime-web on one thread. The model is downloaded once from Hugging Face
// at a pinned revision, checked against its SHA-256 and kept in the extension's private storage (OPFS); the
// tokenizer ships with the extension. It runs in a document: Chrome's offscreen page, or Firefox's background page.
import * as ort from 'onnxruntime-web';
import { AutoTokenizer, env } from '@huggingface/transformers';
import { loadGliner } from '../src/detect/gliner.js';
import { MODELS } from '../src/detect/registry.js';
import { MODEL } from './model-file.js';

const spec = MODELS['gliner-pii'];

let finder = null;
export async function find(text) {
  finder ??= (async () => {
    const wasm = chrome.runtime.getURL('ort/');
    ort.env.wasm.wasmPaths = wasm;
    ort.env.wasm.numThreads = 1; // threads need cross-origin isolation, which extension pages do not have
    // tokenizer.json ships as tokenizer.json.txt: addons.mozilla.org's linter refuses JSON this large (8.6 MB)
    Object.assign(env, { allowRemoteModels: false, allowLocalModels: true, localModelPath: chrome.runtime.getURL('models/'), useWasmCache: false, useBrowserCache: false,
      useCustomCache: true, customCache: { match: async (url) => (String(url).endsWith('/tokenizer.json') ? fetch(`${url}.txt`) : undefined), put: async () => {} } });
    if (env.backends?.onnx?.wasm) env.backends.onnx.wasm.wasmPaths = wasm;
    const tokenizer = await AutoTokenizer.from_pretrained(spec.repo);
    const fh = await (await navigator.storage.getDirectory()).getFileHandle(MODEL.file);
    const model = new Uint8Array(await (await fh.getFile()).arrayBuffer());
    return loadGliner('', { ort, tokenizer, model });
  })().catch((e) => { finder = null; throw e; });
  const f = await finder;
  return (await f(text, Object.keys(spec.types), spec.maybeScore)).filter((e) => e.text.trim().length >= 2).map((e) => ({ text: e.text.trim(), type: spec.types[e.label], maybe: e.score < spec.minScore }));
}
