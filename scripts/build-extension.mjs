// Builds dist/extension/ for Chrome and Edge, or with --firefox dist/extension-firefox/ (load it unpacked, or zip it
// for the stores). --test adds http://127.0.0.1/* to the content script's sites and serves the model from
// http://127.0.0.1:4192/model.onnx, for the browser tests only.
// Firefox: background scripts instead of a service worker, a sidebar instead of the side panel, the promise-based
// browser namespace for chrome, and the Gecko id and data-collection declaration addons.mozilla.org requires (nothing by
// default; the feedback a person chooses to send is optional data, asked for when they send it).
// The optional local model: onnxruntime-web's WebAssembly files and the tokenizer ship with the extension; the model
// itself is downloaded by the person who turns it on (extension/panel.js).
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MODELS } from '../src/detect/registry.js';
import { modelsDir } from '../src/detect/models.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const firefox = process.argv.includes('--firefox');
const test = process.argv.includes('--test');
const out = `${root}dist/extension${firefox ? '-firefox' : ''}`;
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const define = { FIREFOX: String(firefox), AGREE_SITES: JSON.stringify([test ? 'http://127.0.0.1/*' : 'https://*/*']), ...(firefox ? { chrome: 'browser' } : {}), ...(test ? { MODEL_URL: JSON.stringify('http://127.0.0.1:4192/model.onnx') } : {}) };
// onnxruntime-node is gliner.js's Node default; the browser passes onnxruntime-web in its place
const common = { outdir: out, bundle: true, minify: true, loader: { '.json': 'json' }, define, logLevel: 'error', platform: 'browser', external: ['onnxruntime-node'] };
const entries = { background: `${root}extension/background.js`, content: `${root}extension/content.js`, agree: `${root}extension/agree.js`, panel: `${root}extension/panel.js` };
if (firefox) await build({ ...common, entryPoints: entries, format: 'iife', target: 'firefox140' });
else {
  await build({ ...common, entryPoints: entries, format: 'esm', target: 'chrome116' });
  await build({ ...common, entryPoints: { offscreen: `${root}extension/offscreen.js` }, format: 'esm', target: 'chrome116' });
  cpSync(`${root}extension/offscreen.html`, `${out}/offscreen.html`);
}
for (const f of ['panel.html', 'schema.json']) cpSync(`${root}extension/${f}`, `${out}/${f}`);
for (const f of ['LICENSE', 'THIRD_PARTY_LICENSES.txt']) cpSync(`${root}${f}`, `${out}/${f}`);

// onnxruntime-web's WebAssembly (loaded from the extension itself, never a CDN)
const ort = `${root}node_modules/onnxruntime-web/dist`;
mkdirSync(`${out}/ort`);
for (const f of ['ort-wasm-simd-threaded.jsep.wasm', 'ort-wasm-simd-threaded.jsep.mjs']) cpSync(`${ort}/${f}`, `${out}/ort/${f}`);

// the tokenizer: small files, from the models folder or fetched at the pinned revision, each checked by SHA-256
const spec = MODELS['gliner-pii'];
const tok = `${out}/models/${spec.repo}`;
mkdirSync(tok, { recursive: true });
for (const [f, sha] of Object.entries(spec.files).filter(([f]) => !f.endsWith('.onnx'))) {
  const local = `${modelsDir()}/${spec.repo}/${f}`;
  const bytes = existsSync(local) ? readFileSync(local) : Buffer.from(await (await fetch(`https://huggingface.co/${spec.repo}/resolve/${spec.revision}/${f}`)).arrayBuffer());
  if (createHash('sha256').update(bytes).digest('hex') !== sha) throw new Error(`${f} does not match its pinned SHA-256`);
  writeFileSync(`${tok}/${f}${f === 'tokenizer.json' ? '.txt' : ''}`, bytes); // see extension/detector.js
}

const manifest = JSON.parse(readFileSync(`${root}extension/manifest.json`, 'utf8'));
// WebAssembly for the model; network only to download the pinned model from Hugging Face (and its CDN), and the
// feedback a person chooses to send
manifest.content_security_policy.extension_pages = `script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; connect-src 'self' https://huggingface.co https://*.hf.co https://schliewesystems.com${test ? ' http://127.0.0.1:4192' : ''}; base-uri 'none'`;
if (firefox) {
  delete manifest.minimum_chrome_version;
  delete manifest.side_panel;
  delete manifest.storage; // Chrome's managed-policy schema; Firefox reads firm policy from its own policies.json
  manifest.permissions = manifest.permissions.filter((p) => p !== 'sidePanel');
  manifest.background = { scripts: ['background.js'] };
  manifest.sidebar_action = { default_panel: 'panel.html', default_title: 'agent-obf', open_at_install: false };
  manifest.browser_specific_settings = { gecko: { id: 'agent-obf@schliewesystems.com', strict_min_version: '140.0', data_collection_permissions: { required: ['none'], optional: ['technicalAndInteraction', 'personallyIdentifyingInfo'] } } };
} else {
  manifest.background.type = 'module';
  manifest.permissions.push('offscreen');
}
if (test) { manifest.content_scripts[0].matches.push('http://127.0.0.1/*'); manifest.host_permissions = ['http://127.0.0.1/*']; }
writeFileSync(`${out}/manifest.json`, JSON.stringify(manifest, null, 2));
console.log(`${out.replace(root, '')} built${test ? ' (test build)' : ''}`);
