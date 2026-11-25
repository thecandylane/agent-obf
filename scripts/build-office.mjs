// Builds dist/office/: the task pane (engine, name lists and the Word-copy writer bundled in) and the manifest
// pointing at --host, the HTTPS address that will serve these files (default https://localhost:3000 for sideloading).
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';

const root = new URL('..', import.meta.url).pathname;
const i = process.argv.indexOf('--host');
const host = (i > 0 ? process.argv[i + 1] : 'https://localhost:3000').replace(/\/$/, '');
if (!/^https:\/\//.test(host)) throw new Error('--host must be an https:// address');
const out = `${root}dist/office`;
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
await build({ entryPoints: [`${root}office/taskpane.js`], outfile: `${out}/taskpane.js`, bundle: true, format: 'iife', minify: true, target: 'es2020', loader: { '.json': 'json' } });
cpSync(`${root}office/taskpane.html`, `${out}/taskpane.html`);
writeFileSync(`${out}/manifest.xml`, readFileSync(`${root}office/manifest.xml`, 'utf8').replaceAll('HOST', host));
console.log(`dist/office built for ${host}`);
