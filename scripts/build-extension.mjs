// Builds dist/extension/ for Chrome and Edge, or with --firefox dist/extension-firefox/ (load it unpacked, or zip it
// for the stores). --test adds http://127.0.0.1/* to the content script's sites, for the browser tests only.
// Firefox: background scripts instead of a service worker, a sidebar instead of the side panel, the promise-based
// browser namespace for chrome, and the Gecko id and data-collection declaration addons.mozilla.org requires.
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';

const root = new URL('..', import.meta.url).pathname;
const firefox = process.argv.includes('--firefox');
const out = `${root}dist/extension${firefox ? '-firefox' : ''}`;
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build({ entryPoints: { background: `${root}extension/background.js`, content: `${root}extension/content.js`, panel: `${root}extension/panel.js` }, outdir: out, bundle: true, minify: true, loader: { '.json': 'json' },
  ...(firefox ? { format: 'iife', target: 'firefox140', define: { chrome: 'browser' } } : { format: 'esm', target: 'chrome116' }) });
for (const f of ['panel.html', 'schema.json']) cpSync(`${root}extension/${f}`, `${out}/${f}`);
const manifest = JSON.parse(readFileSync(`${root}extension/manifest.json`, 'utf8'));
if (firefox) {
  delete manifest.minimum_chrome_version;
  delete manifest.side_panel;
  manifest.permissions = manifest.permissions.filter((p) => p !== 'sidePanel');
  manifest.background = { scripts: ['background.js'] };
  manifest.sidebar_action = { default_panel: 'panel.html', default_title: 'agent-obf', open_at_install: false };
  manifest.browser_specific_settings = { gecko: { id: 'agent-obf@schliewesystems.com', strict_min_version: '140.0', data_collection_permissions: { required: ['none'] } } };
} else manifest.background.type = 'module';
if (process.argv.includes('--test')) manifest.content_scripts[0].matches.push('http://127.0.0.1/*');
writeFileSync(`${out}/manifest.json`, JSON.stringify(manifest, null, 2));
console.log(`${out.replace(root, '')} built${process.argv.includes('--test') ? ' (test build)' : ''}`);
