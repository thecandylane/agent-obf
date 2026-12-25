// Builds dist/office/: the task pane (engine, name lists and the Word-copy writer bundled in) and the manifest
// pointing at --host, the HTTPS address that will serve these files (default https://localhost:3000 for sideloading).
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const i = process.argv.indexOf('--host');
const host = (i > 0 ? process.argv[i + 1] : 'https://localhost:3000').replace(/\/$/, '');
if (!/^https:\/\//.test(host)) throw new Error('--host must be an https:// address');
const out = `${root}dist/office`;
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
await build({ entryPoints: [`${root}office/taskpane.js`], outfile: `${out}/taskpane.js`, bundle: true, format: 'iife', minify: true, target: 'es2020', loader: { '.json': 'json' }, define: { VERSION: JSON.stringify(JSON.parse(readFileSync(`${root}package.json`, 'utf8')).version) } });
cpSync(`${root}office/taskpane.html`, `${out}/taskpane.html`);
for (const f of ['LICENSE', 'THIRD_PARTY_LICENSES.txt']) cpSync(`${root}${f}`, `${out}/${f}`);
writeFileSync(`${out}/manifest.xml`, readFileSync(`${root}office/manifest.xml`, 'utf8').replaceAll('HOST', host));
// the manifest's icons: a green square with a white bar (a placeholder over text), drawn as a PNG here
function png(size) {
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = ~0; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
  const chunk = (type, data) => { const out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length); out.write(type, 4); data.copy(out, 8); out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length); return out; };
  const raw = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const bar = y > size * 0.42 && y < size * 0.58 && x > size * 0.2 && x < size * 0.8;
    raw.set(bar ? [255, 255, 255] : [17, 115, 75], y * (size * 3 + 1) + 1 + x * 3);
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size); ihdr.writeUInt32BE(size, 4); ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
writeFileSync(`${out}/icon-32.png`, png(32));
writeFileSync(`${out}/icon-64.png`, png(64));
writeFileSync(`${out}/support.html`, '<!doctype html><meta charset="utf-8"><title>agent-obf support</title><p>agent-obf runs inside Word and never sends your document anywhere. Only feedback you choose to send leaves Word. Ask your administrator, or see the project README.</p>');
console.log(`dist/office built for ${host}`);
