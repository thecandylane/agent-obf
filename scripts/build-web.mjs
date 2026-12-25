// Builds dist/review.html: one file with the engine and the name lists inside, and a CSP that allows only its own
// two inline scripts (by hash) and nothing on the network. Open it from disk, host it anywhere, or embed it.
// AGENT_OBF_EMBED_ORIGINS (comma-separated, e.g. https://app.example.com) names the host pages that may embed it;
// without it, only a page on the review page's own origin can.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const { outputFiles } = await build({ entryPoints: [`${root}web/entry.js`], bundle: true, format: 'iife', globalName: 'AgentObf', minify: true, write: false, platform: 'browser', target: 'es2022' });
const safe = (s) => s.replace(/<\/(script)/gi, '<\\/$1');
let html = readFileSync(`${root}web/review.html`, 'utf8')
  .replace('/*ENGINE*/', () => safe(outputFiles[0].text))
  .replace('/*NAMES*/', () => safe(readFileSync(`${root}data/names.json`, 'utf8').trim()))
  .replace('/*EMBED_ORIGINS*/[]', () => safe(JSON.stringify((process.env.AGENT_OBF_EMBED_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean).map((o) => new URL(o).origin))));
const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`);
html = html.replace('/*CSP_SCRIPTS*/', hashes.join(' '));
// one file, so the licenses travel inside it
html += `\n<!--\n${['LICENSE', 'THIRD_PARTY_LICENSES.txt'].map((f) => readFileSync(root + f, 'utf8')).join('\n\n')}\n-->\n`;
mkdirSync(`${root}dist`, { recursive: true });
writeFileSync(`${root}dist/review.html`, html);
console.log(`dist/review.html ${(html.length / 1024).toFixed(0)} KB, ${hashes.length} scripts pinned by hash`);
