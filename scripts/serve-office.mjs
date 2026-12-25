// Serves dist/office/ over HTTPS for sideloading (Word on the web or desktop). The certificate is Microsoft's
// development one: run `npx office-addin-dev-certs install` once (it asks for your password to trust its CA).
import { createServer } from 'node:https';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, normalize, extname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../dist/office/', import.meta.url));
const i = process.argv.indexOf('--port');
const port = i > 0 ? +process.argv[i + 1] : 3000;
const certs = join(homedir(), '.office-addin-dev-certs');
if (!existsSync(join(certs, 'localhost.crt'))) {
  console.error('No development certificate. Run once:  npx office-addin-dev-certs install');
  process.exit(1);
}
if (!existsSync(join(root, 'manifest.xml'))) { console.error('Run npm run build:office first.'); process.exit(1); }
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.xml': 'application/xml', '.png': 'image/png' };
createServer({ cert: readFileSync(join(certs, 'localhost.crt')), key: readFileSync(join(certs, 'localhost.key')) }, (req, res) => {
  let path;
  try { path = decodeURIComponent(new URL(req.url, 'https://localhost').pathname); } catch { res.writeHead(400); return res.end('bad path'); }
  if (path === '/') { res.writeHead(302, { location: '/taskpane.html' }); return res.end(); }
  const file = normalize(join(root, path));
  if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(file));
}).listen(port, '127.0.0.1', () => console.log(`serving dist/office at https://localhost:${port}/ (manifest: dist/office/manifest.xml)`));
