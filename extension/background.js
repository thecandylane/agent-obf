// The engine and every tab's key live here, never in the page. Keys are kept in chrome.storage.session (memory
// only, cleared when the browser closes, not readable by content scripts) so a service-worker restart loses nothing.
import { scrub, restore, setNameLists } from '../src/index.js';
import names from '../data/names.json';

setNameLists(names);
const WEAK = new Set(['first-name', 'camel', 'said', 'model']);
settings();
chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

// managed storage can stay pending on a browser no admin manages, so it gets half a second, once per worker start
let managedCache = null;
chrome.storage.onChanged.addListener((_, area) => { if (area === 'managed') managedCache = null; });
async function settings() {
  managedCache ??= Promise.race([chrome.storage.managed.get(null), new Promise((r) => setTimeout(r, 500, {}))]).catch(() => ({}));
  const managed = await managedCache;
  const user = await chrome.storage.local.get(['enabled', 'policy', 'terms']);
  const locked = !!managed.locked;
  // the user may make the policy stricter, never looser than the firm's
  const policy = managed.policy === 'block' || user.policy === 'block' ? 'block' : 'flag';
  return {
    enabled: locked ? true : user.enabled !== false,
    policy, locked,
    terms: [managed.terms, user.terms].filter(Boolean).join('\n'),
    categories: managed.categories,
  };
}

const keyOf = (tabId) => `tab:${tabId}`;
async function sessionOf(tabId) { return (await chrome.storage.session.get(keyOf(tabId)))[keyOf(tabId)] ?? null; }

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    // only our own content scripts (in a tab) and our own pages may ask
    if (sender.id !== chrome.runtime.id) return reply({ error: 'refused' });
    // a content script speaks for its own tab; only the extension's own pages (the panel) may name a tab
    const fromPage = sender.url?.startsWith(chrome.runtime.getURL(''));
    const tabId = fromPage ? msg.tabId : sender.tab?.id;
    if (tabId == null) return reply({ error: 'no tab' });
    if (msg.type === 'scrub') {
      const s = await settings();
      if (!s.enabled) return reply({ text: msg.text, counts: {}, off: true });
      const prev = await sessionOf(tabId);
      const r = scrub(msg.text, { terms: s.terms, categories: s.categories, session: prev?.session });
      const weak = [...new Set(r.spans.filter((x) => { const own = x.sources.filter((y) => y !== 'alias' && y !== 'session'); return own.length === 1 && WEAK.has(own[0]); }).map((x) => x.id))];
      if (s.policy === 'block' && weak.length) {
        await chrome.storage.session.set({ [`pending:${tabId}`]: { text: msg.text, weak } });
        return reply({ held: true, weak: weak.length });
      }
      await chrome.storage.session.set({ [keyOf(tabId)]: { session: r.session, key: r.key, at: Date.now() } });
      return reply({ text: r.text, counts: r.counts, weak: weak.length });
    }
    if (msg.type === 'restore') {
      const prev = await sessionOf(tabId);
      if (!prev) return reply({ text: msg.text, restored: 0 });
      const ids = new Set(Object.keys(prev.key.map));
      const found = [...msg.text.matchAll(/\[?\b([A-Za-z][A-Za-z_]*?)[ _-](\d+)\b\]?/g)].map((m) => `${m[1].toUpperCase()}_${m[2]}`);
      return reply({ text: restore(msg.text, prev.key), restored: found.filter((id) => ids.has(id)).length, invented: [...new Set(found.filter((id) => !ids.has(id) && /^[A-Z_]+_\d+$/.test(id) && /^(?:PERSON|ORG|EMAIL|PHONE|ACCOUNT|ADDRESS|PLACE|ID|ROUTING|CARD|SSN|PRIVATE|HANDLE|URL|IBAN)_/.test(id)))] });
    }
    if (msg.type === 'status') {
      const s = await settings();
      const prev = await sessionOf(tabId);
      const pending = (await chrome.storage.session.get(`pending:${tabId}`))[`pending:${tabId}`] ?? null;
      return reply({ ...s, terms: undefined, hidden: prev ? Object.keys(prev.key.map).length : 0, pending: pending?.weak.length ?? 0 });
    }
    if (msg.type === 'forget') {
      await chrome.storage.session.remove([keyOf(tabId), `pending:${tabId}`]);
      return reply({ ok: true });
    }
    reply({ error: 'unknown' });
  })();
  return true;
});

chrome.tabs?.onRemoved.addListener((tabId) => chrome.storage.session.remove([keyOf(tabId), `pending:${tabId}`]));
