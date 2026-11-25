// Builds dist/extension/ (load it unpacked, or zip it for the stores). --test adds http://127.0.0.1/* to the
// content script's sites, for the browser test only.
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';

const root = new URL('..', import.meta.url).pathname;
const out = `${root}dist/extension`;
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build({ entryPoints: { background: `${root}extension/background.js`, content: `${root}extension/content.js`, panel: `${root}extension/panel.js` }, outdir: out, bundle: true, format: 'esm', minify: true, target: 'chrome116', loader: { '.json': 'json' } });
for (const f of ['panel.html', 'schema.json']) cpSync(`${root}extension/${f}`, `${out}/${f}`);
const manifest = JSON.parse(readFileSync(`${root}extension/manifest.json`, 'utf8'));
manifest.background.type = 'module';
if (process.argv.includes('--test')) manifest.content_scripts[0].matches.push('http://127.0.0.1/*');
writeFileSync(`${out}/manifest.json`, JSON.stringify(manifest, null, 2));
console.log(`dist/extension built${process.argv.includes('--test') ? ' (test build)' : ''}`);
