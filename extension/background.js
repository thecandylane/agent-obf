// The engine and every tab's key live here, never in the page. Keys are kept in chrome.storage.session (memory
// only, cleared when the browser closes, not readable by content scripts) so a service-worker restart loses nothing.
import { scrub, restore, weakIds, setNameLists } from '../src/index.js';
import { MODELS } from '../src/detect/registry.js';
import { feedbackReport, sendFeedback, consentFor } from '../src/feedback.js';
import names from '../data/names.json';

setNameLists(names);
chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
// Firefox has a sidebar instead of a side panel; the toolbar button opens it (sidebarAction.open needs a user action)
if (chrome.sidebarAction) chrome.action.onClicked.addListener(() => chrome.sidebarAction.open());

// The firm's policy, read once per worker start. A browser no admin manages answers {} (Chrome) or refuses (Firefox):
// no policy. A read that has not answered yet is not "no policy": settings() waits (half a second for the panel, ten
// for a paste; a cold start can take a second), then reports the policy as unknown, locked and strict, and the scrub
// refuses the paste until the read answers.
let managedRead = null;
chrome.storage.onChanged.addListener((_, area) => { if (area === 'managed') managedRead = null; });
const UNKNOWN = { unknown: true, locked: true, policy: 'block', feedback: false, strict: true };
settings();
async function settings(wait = 500) {
  managedRead ??= chrome.storage.managed.get(null).then((m) => m ?? {}, () => ({}));
  let timer;
  const managed = await Promise.race([managedRead, new Promise((r) => { timer = setTimeout(r, wait, UNKNOWN); })]);
  clearTimeout(timer);
  const user = await chrome.storage.local.get(['enabled', 'policy', 'terms', 'detect', 'model', 'strict']);
  const locked = !!managed.locked;
  // the user may make the policy stricter, never looser than the firm's
  const policy = managed.policy === 'block' || user.policy === 'block' ? 'block' : 'flag';
  return {
    enabled: locked ? true : user.enabled !== false,
    policy, locked, feedback: managed.feedback !== false, unknown: !!managed.unknown,
    terms: [managed.terms, user.terms].filter(Boolean).join('\n'),
    categories: managed.categories,
    // strict mode: on when the firm or the person turns it on; the person cannot turn off the firm's
    strict: managed.strict === true || user.strict === true, strictByFirm: managed.strict === true,
    // the model runs only when the person turned it on and the verified file is in place
    detect: user.detect === true && user.model === MODELS['gliner-pii'].files['onnx/model_quint8.onnx'],
  };
}

// The model needs a document: Firefox's background is one; Chrome gets an offscreen page, made once.
async function detect(text) {
  if (FIREFOX) return (await import('./detector.js')).find(text);
  if (!(await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length)
    await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['WORKERS'], justification: 'Runs the local name-finding model on pasted text; nothing is sent anywhere.' }).catch((e) => { if (!/single offscreen/i.test(e.message)) throw e; });
  const r = await chrome.runtime.sendMessage({ target: 'offscreen', text });
  if (!r || r.error) throw new Error(r?.error ?? 'no answer from the model');
  return r.found;
}

const keyOf = (tabId) => `tab:${tabId}`;
async function sessionOf(tabId) { return (await chrome.storage.session.get(keyOf(tabId)))[keyOf(tabId)] ?? null; }

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.target === 'offscreen') return; // for the offscreen page, not for this listener
  (async () => {
    // only our own content scripts (in a tab) and our own pages may ask
    if (sender.id !== chrome.runtime.id) return reply({ error: 'refused' });
    // a content script speaks for its own tab; only the extension's own pages (the panel) may name a tab
    const fromPage = sender.url?.startsWith(chrome.runtime.getURL(''));
    const tabId = fromPage ? msg.tabId : sender.tab?.id;
    if (tabId == null) return reply({ error: 'no tab' });
    if (msg.type === 'scrub') {
      const s = await settings(10_000);
      // without the firm's word list the paste would go out less scrubbed than the firm asked for
      if (s.unknown) return reply({ error: "your firm's policy has not been read yet; paste again in a moment" });
      if (!s.enabled) return reply({ text: msg.text, counts: {}, off: true });
      const prev = await sessionOf(tabId);
      let found = [];
      if (s.detect) {
        // a model that fails stops the paste: never send text less checked than the person asked for
        try { found = await detect(msg.text); } catch (e) { return reply({ error: `the local model failed: ${e.message}` }); }
      }
      const r = scrub(msg.text, { terms: s.terms, categories: s.categories, strict: s.strict, session: prev?.session, found });
      const weak = weakIds(r);
      if (s.policy === 'block' && weak.length) {
        await chrome.storage.session.set({ [`pending:${tabId}`]: { text: msg.text, weak } });
        return reply({ held: true, weak: weak.length });
      }
      await chrome.storage.session.set({ [keyOf(tabId)]: { session: r.session, key: r.key, at: Date.now() } });
      return reply({ text: r.text, counts: r.counts, weak: weak.length, check: r.residual.map((x) => x.text) });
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
    if (msg.type === 'feedback-preview' || msg.type === 'feedback-send') {
      const s = await settings();
      if (s.feedback === false) return reply({ error: 'Your firm has turned feedback off.' });
      const prev = await sessionOf(tabId);
      const diag = msg.diag ? { browser: FIREFOX ? 'firefox' : 'chromium', policy: s.policy, enabled: s.enabled, locked: s.locked, model: !!s.detect, hiddenInTab: prev ? Object.keys(prev.key.map).length : 0 } : null;
      let report;
      try { report = feedbackReport({ surface: 'extension', version: chrome.runtime.getManifest().version, kind: msg.kind, message: msg.message, contact: msg.contact ?? '', diag }, (t) => scrub(t, { terms: s.terms }).text); } catch (e) { return reply({ error: e.message }); }
      if (msg.type === 'feedback-preview') return reply({ report });
      // Firefox asks the person before data leaves (its built-in data consent, declared optional in the manifest): the
      // report goes only once technical data is allowed, and an email for a reply only once personal data is
      if (FIREFOX) {
        const granted = (await chrome.permissions.getAll()).data_collection ?? [];
        if (!consentFor(report).every((c) => granted.includes(c))) return reply({ error: 'Not sent: Firefox has not been allowed to send it. Allow it when Firefox asks, or under Permissions and data in about:addons.' });
      }
      try { await sendFeedback(report); return reply({ ok: true }); } catch (e) { return reply({ error: e.message }); }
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
