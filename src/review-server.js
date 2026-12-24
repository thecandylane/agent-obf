// `agent-obf review`: the review page (web/review.html) for one document, served to this machine's own browser, with
// what the local models found. Unlike the page opened from disk it can save: the words the person hides go to their
// word list, and the key goes beside the document.
//
// The address holds a random token, and every request needs it. It listens on 127.0.0.1 only and answers only to that
// name, so a web page whose own name was pointed at 127.0.0.1 is refused. The page may talk to this server and nothing else.
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseTermList } from './terms.js';
import { writeNew } from './guard.js';

const root = new URL('..', import.meta.url);
const read = (f) => readFileSync(new URL(f, root), 'utf8');
const MAX_BODY = 64 * 2 ** 20;
const CSP = "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const ENGINE = '<script>/*ENGINE*/</script>';

/** The page's two inline scripts become one module that imports the engine's own files, so nothing has to be built. */
function pageFiles() {
  const html = read('web/review.html');
  const at = html.indexOf(ENGINE);
  const [, script] = /<script>([\s\S]*)<\/script>/.exec(html.slice(at + ENGINE.length));
  const files = new Map([
    ['', ['text/html', html.slice(0, at).replace(/<!-- No network at all[^>]*-->\n/, '').replace(/<meta http-equiv="Content-Security-Policy"[^>]*>\n/, '')
      + '<script type="module" src="app.js"></script>\n</body>\n</html>\n']],
    ['app.js', ['text/javascript', `import * as AgentObf from './web/entry.js';\n${script.replace('/*LOCAL*/false', 'true').replace('/*NAMES*/', () => read('data/names.json').trim())}`]],
    ['web/entry.js', ['text/javascript', read('web/entry.js')]],
  ]);
  for (const f of readdirSync(new URL('src/', root))) if (f.endsWith('.js')) files.set(`src/${f}`, ['text/javascript', read(`src/${f}`)]);
  return files;
}

/**
 * Keeps the words of one review in a word list file: save(words, gone) makes the file hold what it held before, plus
 * exactly these, so taking a word back takes its line out. `gone`: words an earlier review left in ("= KEEP") and this
 * one does not; their lines go, and come back when they are no longer among `gone`. A word hidden now takes its KEEP
 * line out too. Lines someone else adds meanwhile stay. Returns the words that a line of the list cannot hold
 * ("Group #4": a # starts a comment); they count in this document only.
 */
export function wordSaver(file) {
  let mine = [], taken = [];
  const one = (l) => { const p = parseTermList(l); return p.length === 1 ? { word: p[0].word.toLowerCase(), type: p[0].type } : null; };
  return (words, gone = []) => {
    const line = (w) => `${w.word} = ${w.type}`;
    const fits = (w) => { const p = parseTermList(line(w)); return p.length === 1 && p[0].word === w.word && p[0].type === w.type; };
    const target = existsSync(file) ? realpathSync(file) : file; // a linked list stays a link
    const text = existsSync(target) ? readFileSync(target, 'utf8') : '';
    const lines = text ? text.replace(/\n$/, '').split('\n') : [];
    for (const l of mine) { const i = lines.lastIndexOf(l); if (i >= 0) lines.splice(i, 1); }
    for (const t of taken.reverse()) lines.splice(Math.min(t.at, lines.length), 0, t.line);
    taken = [];
    const out = new Set([...gone, ...words.filter((w) => w.type !== 'KEEP').map((w) => w.word)].map((w) => w.toLowerCase()));
    for (let i = 0; i < lines.length;) {
      const l = one(lines[i]);
      if (l?.type === 'KEEP' && out.has(l.word)) taken.push({ at: i, line: lines.splice(i, 1)[0] }); else i++;
    }
    const have = new Set(parseTermList(lines.join('\n')).map((t) => t.word.toLowerCase()));
    const add = [];
    for (const w of words) if (fits(w) && !have.has(w.word.toLowerCase())) { have.add(w.word.toLowerCase()); add.push(line(w)); }
    const now = [...lines, ...add].map((l) => `${l}\n`).join('');
    if (now !== text && (text || now)) {
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeNew(target, now, existsSync(target) ? statSync(target).mode & 0o777 : 0o600);
    }
    mine = add;
    return words.filter((w) => !fits(w)).map((w) => w.word);
  };
}

/** doc: what the page loads ({ name, text, found, terms, ... }); bytes: a .docx, for an edited copy. */
export async function serveReview({ doc, bytes = null, saveWords, saveKey }) {
  const files = pageFiles();
  const token = randomBytes(24).toString('hex');
  let host;
  const server = createServer(async (req, res) => {
    const send = (status, type, body) => {
      res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer', 'cross-origin-resource-policy': 'same-origin', 'content-security-policy': CSP });
      res.end(body);
    };
    const json = (status, o) => send(status, 'application/json', JSON.stringify(o));
    try {
      const [, given = '', ...rest] = (req.url ?? '').split('?')[0].split('/');
      const known = /^[0-9a-f]{48}$/.test(given) && timingSafeEqual(Buffer.from(given), Buffer.from(token));
      if (req.headers.host !== host || !known) return json(404, { error: 'not found' });
      const path = rest.join('/');
      if (req.method === 'GET') {
        if (path === 'doc') return json(200, { ...doc, docx: !!bytes });
        if (path === 'file' && bytes) return send(200, 'application/octet-stream', bytes);
        const f = files.get(path);
        return f ? send(200, ...f) : json(404, { error: 'not found' });
      }
      if (req.method !== 'PUT' || !['words', 'key'].includes(path)) return json(405, { error: 'not allowed' });
      if (req.headers.origin && req.headers.origin !== `http://${host}`) return json(403, { error: 'refused' });
      const chunks = [];
      let size = 0;
      for await (const c of req) { size += c.length; if (size > MAX_BODY) return json(413, { error: 'too large' }); chunks.push(c); }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (path === 'words') {
        const { words, gone = [] } = body ?? {};
        const word = (w) => typeof w === 'string' && w.length <= 200 && !/[\r\n]/.test(w);
        const ok = Array.isArray(words) && Array.isArray(gone) && gone.every(word) && words.every((w) => word(w?.word) && /^[A-Z_]{2,20}$/.test(w.type));
        return ok ? json(200, { notSaved: saveWords(words.map(({ word: w, type }) => ({ word: w, type })), gone) }) : json(400, { error: 'not a word list' });
      }
      const map = body?.map;
      if (!map || typeof map !== 'object' || Array.isArray(map) || !Object.entries(map).every(([k, v]) => /^[A-Z_]+_\d+$/.test(k) && typeof v === 'string')) return json(400, { error: 'not a key' });
      saveKey({ version: 1, map });
      return json(200, { ok: true });
    } catch (e) { if (!res.headersSent) json(e instanceof SyntaxError ? 400 : 500, { error: e.message }); }
  });
  await new Promise((r, no) => { server.on('error', no); server.listen(0, '127.0.0.1', r); });
  host = `127.0.0.1:${server.address().port}`;
  return { url: `http://${host}/${token}/`, close: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); } };
}
