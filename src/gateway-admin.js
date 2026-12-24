// The gateway's review page: held requests, each value with the scrubbed text around it, hide or leave as written.
// It listens on its own address (config.admin, default 127.0.0.1:8788), never on the gateway's.
//
// Who may review:
//   adminToken (or AGENT_OBF_ADMIN_TOKEN)  a shared bearer token, typed into the page; for a small firm
//   adminAuth: 'proxy'                     an OIDC proxy in front (oauth2-proxy): the reviewer is X-Forwarded-Email,
//                                          believed only on a request that also carries X-Agent-Obf-Proxy-Secret,
//                                          equal to proxySecret (or AGENT_OBF_PROXY_SECRET), which the proxy injects
//                                          (oauth2-proxy: injectRequestHeaders with a secretSource); keep the admin
//                                          port reachable only through that proxy as well
//   neither                                loopback only, the reviewer is "local"
// Values come from staff prompts, so the page only ever sets them as text, and its CSP allows no inline script.
import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>agent-obf review</title><style>
:root{--bg:#f4f6f8;--panel:#fff;--ink:#1d2530;--muted:#5b6673;--line:#d5dbe1;--accent:#11734b;--mark:#fdf0d2}
@media (prefers-color-scheme:dark){:root{--bg:#12171c;--panel:#192028;--ink:#e3e8ee;--muted:#9aa6b2;--line:#2e3842;--accent:#4fd08f;--mark:#3a2c0e;color-scheme:dark}}
body{margin:0;padding:16px;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,sans-serif;max-width:860px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:14px;margin:12px 0}
.muted{color:var(--muted);font-size:13px} code,.ctx{font:13px/1.5 ui-monospace,Menlo,monospace} .ctx{white-space:pre-wrap;overflow-wrap:anywhere;margin:6px 0}
mark{background:var(--mark);color:inherit;padding:0 2px} .row{display:flex;gap:10px;align-items:baseline;flex-wrap:wrap;margin:4px 0} button.quiet{background:none;color:var(--accent);padding:1px 8px} button{font:inherit;padding:5px 12px;border-radius:8px;border:1px solid var(--accent);background:var(--accent);color:var(--panel);cursor:pointer}
label{margin-right:14px} .val{font-weight:600}
</style></head><body><h1>Held for review</h1>
<p class="muted">Each value below was found on thin evidence. Hide it, or leave it as written. Your choice joins the firm's word list, for everyone, so the person who sent it can send it again, and the same value is not held next time. You can take a choice back below.</p>
<p id="auth" hidden><input id="token" type="password" placeholder="Review token" aria-label="Review token"> <button id="go">Open</button></p>
<p id="status" role="status" class="muted"></p><div id="list"></div>
<details id="past" hidden><summary id="pastn"></summary><p class="muted">Take one back, and the next request with that value is held again.</p><div id="decided"></div></details><script src="admin.js"></script></body></html>`;

const SCRIPT = `
const $ = (id) => document.getElementById(id);
let token = ''; try { token = sessionStorage.getItem('agent-obf-token') || ''; } catch {}
const call = async (path, init = {}) => {
  const r = await fetch(path, { ...init, headers: { 'x-agent-obf': 'review', 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) } });
  if (r.status === 401) { $('auth').hidden = false; throw new Error('Enter the review token.'); }
  const body = await r.json(); if (!r.ok) throw new Error(body.error || r.statusText); return body;
};
const el = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = text; if (cls) n.className = cls; return n; };
// at: where the gateway put this value's placeholder; the client may have written "[PERSON_1]" elsewhere in the text
function context(text, id, at) {
  const p = el('p', null, 'ctx');
  if (!(at >= 0) || text.slice(at, at + id.length + 2) !== '[' + id + ']') { p.textContent = text; return p; }
  p.append(text.slice(0, at), el('mark', '[' + id + ']'), text.slice(at + id.length + 2)); return p;
}
// what was decided before, newest first; "Take back" forgets one
async function past() {
  const { decided, kept } = await call('api/decided'); $('decided').replaceChildren();
  $('past').hidden = !decided.length; $('pastn').textContent = 'Past choices (' + decided.length + ')' + (kept ? '' : ', forgotten when the gateway stops: its config names no decisions file');
  for (const d of decided) {
    const row = el('p', null, 'row'), b = el('button', 'Take back', 'quiet');
    row.append(el('span', d.value, 'val'), el('span', (d.choice === 'hide' ? 'hidden' : 'left as written') + ' · ' + (d.by || '') + (d.at ? ' · ' + new Date(d.at).toLocaleString() : ''), 'muted'), b);
    b.onclick = async () => { try { await call('api/undo', { method: 'POST', body: JSON.stringify({ value: d.value }) }); await past(); $('status').textContent = 'Taken back.'; } catch (e) { $('status').textContent = e.message; } };
    $('decided').append(row);
  }
}
async function load() {
  $('status').textContent = 'Loading…';
  try {
    const { held } = await call('api/held'); $('list').replaceChildren();
    $('status').textContent = held.length ? held.length + ' held request(s).' : 'Nothing is held.';
    for (const h of held) {
      const card = el('div', null, 'card'); card.append(el('p', new Date(h.at).toLocaleString() + ' · ' + (h.model || h.api), 'muted'));
      for (const it of h.items) {
        const row = el('div'); const v = el('p'); v.append(el('span', it.value, 'val'), ' ', el('code', it.id));
        row.append(v, context(it.context, it.id, it.at));
        for (const [val, label] of [['hide', 'Hide it'], ['keep', 'Leave it as written']]) {
          const l = el('label'); const r = el('input'); r.type = 'radio'; r.name = h.id + ':' + it.id; r.value = val; l.append(r, ' ' + label); row.append(l);
        }
        card.append(row);
      }
      const b = el('button', 'Decide'); b.onclick = async () => {
        const values = {}; for (const it of h.items) { const c = card.querySelector('input[name="' + CSS.escape(h.id + ':' + it.id) + '"]:checked'); if (c) values[it.id] = c.value; }
        try { await call('api/held/' + h.id, { method: 'POST', body: JSON.stringify({ values }) }); load(); } catch (e) { $('status').textContent = e.message; }
      };
      card.append(b); $('list').append(card);
    }
    await past();
  } catch (e) { $('status').textContent = e.message; }
}
$('go').onclick = () => { token = $('token').value; try { sessionStorage.setItem('agent-obf-token', token); } catch {} $('auth').hidden = true; load(); };
load();`;

const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };

export function createAdmin(gateway, config = {}) {
  const token = config.adminToken ?? process.env.AGENT_OBF_ADMIN_TOKEN;
  const proxySecret = config.proxySecret ?? process.env.AGENT_OBF_PROXY_SECRET;
  // a header any client can set is no sign-in by itself
  if (config.adminAuth === 'proxy' && !proxySecret)
    throw new Error('adminAuth "proxy" needs proxySecret (or AGENT_OBF_PROXY_SECRET), sent by the proxy as X-Agent-Obf-Proxy-Secret');
  const [host] = (config.admin ?? '127.0.0.1:8788').split(':');
  if (!token && config.adminAuth !== 'proxy' && !['127.0.0.1', 'localhost', '::1'].includes(host))
    throw new Error('the review page listens beyond this machine: set adminToken (or AGENT_OBF_ADMIN_TOKEN), or adminAuth: "proxy" behind an OIDC proxy');
  const send = (res, code, type, body) => {
    res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" });
    res.end(body);
  };
  const json = (res, code, obj) => send(res, code, 'application/json', JSON.stringify(obj));
  // no request may throw out of the handler: an unhandled rejection would end the process, and the gateway with it
  const handle = async (req, res) => {
    // loopback only: a page whose name was rebound to 127.0.0.1 still sends its own name, so refuse any other Host
    if (!token && config.adminAuth !== 'proxy' && !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(req.headers.host ?? '')) return json(res, 421, { error: 'wrong Host' });
    let path;
    try { path = new URL(req.url, 'http://x').pathname; } catch { return json(res, 400, { error: 'bad request target' }); }
    if (req.method === 'GET' && path === '/') return send(res, 200, 'text/html; charset=utf-8', PAGE);
    if (req.method === 'GET' && path === '/admin.js') return send(res, 200, 'text/javascript', SCRIPT);
    if (!path.startsWith('/api/')) return json(res, 404, { error: 'not found' });
    // the reviewer, by the configured rule
    let reviewer = 'local';
    if (config.adminAuth === 'proxy') {
      if (!same(req.headers['x-agent-obf-proxy-secret'] ?? '', proxySecret)) return json(res, 401, { error: 'not from the sign-in proxy' });
      reviewer = req.headers['x-forwarded-email'];
      if (!reviewer) return json(res, 401, { error: 'no signed-in reviewer (expected X-Forwarded-Email from the OIDC proxy)' });
    } else if (token) {
      if (!same(req.headers.authorization ?? '', `Bearer ${token}`)) return json(res, 401, { error: 'wrong or missing token' });
      reviewer = 'token';
    }
    // a custom header a cross-site form cannot send (CSRF), on every API call
    if (req.headers['x-agent-obf'] !== 'review') return json(res, 403, { error: 'missing x-agent-obf header' });
    if (req.method === 'GET' && path === '/api/held') return json(res, 200, { held: gateway.held() });
    if (req.method === 'GET' && path === '/api/decided') return json(res, 200, { decided: gateway.decided(), kept: gateway.decisionsKept });
    const m = path.match(/^\/api\/held\/([0-9a-f]{12})$/);
    if (req.method === 'POST' && (m || path === '/api/undo')) {
      let body;
      try { const c = []; let n = 0; for await (const x of req) { if ((n += x.length) > 1 << 20) throw 0; c.push(x); } body = JSON.parse(Buffer.concat(c).toString('utf8')); } catch { return json(res, 400, { error: 'not JSON' }); }
      try { if (m) gateway.review(m[1], body?.values, reviewer); else gateway.undo(body?.value, reviewer); return json(res, 200, { ok: true }); } catch (e) { return json(res, 400, { error: e.message }); }
    }
    return json(res, 404, { error: 'not found' });
  };
  return createServer((req, res) => handle(req, res).catch(() => { if (!res.headersSent) json(res, 500, { error: 'failed' }); else res.destroy(); }));
}
