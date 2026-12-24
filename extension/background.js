// The engine and every tab's key live here, never in the page. Keys are kept in chrome.storage.session (memory
// only, cleared when the browser closes, not readable by content scripts) so a service-worker restart loses nothing.
import { scrub, restore, placeholders, weakIds, keepKeys, keepWord, parseTermList, setNameLists } from '../src/index.js';
import { MODELS } from '../src/detect/registry.js';
import { feedbackReport, sendFeedback, consentFor } from '../src/feedback.js';
import { setWord, dropWord } from './words.js';
import { startPolicies, policyMessage, agreeOn } from './policy-store.js';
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
// settings, the word list and the policy list are for the extension's own pages, not its scripts in a chat page
chrome.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' });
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
    terms: [managed.terms, user.terms].filter(Boolean).join('\n'), firm: managed.terms ?? '', own: user.terms ?? '',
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
const heldOf = (tabId) => `pending:${tabId}`;
const stored = async (k) => (await chrome.storage.session.get(k))[k] ?? null;
// A tab's record: { session, key, at, frame } and what the person decided there: keep (entities left in, by key), ok
// (guesses they looked at), hide (words they added, [{ word, type }]) and check (words left in that may be names).
const sessionOf = (tabId) => stored(keyOf(tabId));

// One change at a time for each tab. Two pastes at once would both number from the same key, and one placeholder would
// then stand for two people.
const turns = new Map();
const inTurn = (tabId, f) => {
  const p = (turns.get(tabId) ?? Promise.resolve()).then(f), last = p.catch(() => {});
  turns.set(tabId, last);
  last.then(() => { if (turns.get(tabId) === last) turns.delete(tabId); });
  return p;
};

/** Scrubs a text for a tab, with the lists and all the person decided there. `guesses`: thin finds not looked at yet. */
function scrubFor(rec, text, s, found) {
  const r = scrub(text, { terms: [...parseTermList(s.terms), ...(rec?.hide ?? [])], categories: s.categories, strict: s.strict, session: rec?.session, keep: rec?.keep, found });
  const weak = new Set(weakIds(r));
  return { r, guesses: r.entities.filter((e) => weak.has(e.id) && !rec?.ok?.includes(e.key)) };
}
async function keepRecord(tabId, rec, r) {
  const check = new Map((rec?.check ?? []).map((c) => [c.text.toLowerCase(), c]));
  for (const { text, type } of r.residual) check.set(text.toLowerCase(), { text, type });
  const next = { ...rec, session: { entities: r.entities }, key: r.key, check: [...check.values()].slice(-40), at: Date.now() };
  await chrome.storage.session.set({ [keyOf(tabId)]: next });
  return next;
}

/** The keys, among these entities, that the firm's own list hides: those stay hidden whatever the person says. */
function firmKeys(s, entities) {
  if (!s.firm) return new Set();
  let text = ''; const at = [];
  for (const e of entities) for (const v of e.values) { at.push([text.length, e.key]); text += `${v} |||| `; } // no word of a list reaches across four bars
  const hit = scrub(text, { terms: s.firm, spansOnly: true }).spans.filter((x) => x.sources.includes('term'));
  return new Set(hit.map((h) => at.findLast(([start]) => start <= h.start)[1]));
}

// the message box: the content script reads it and changes it, only when the panel asks
const inPage = (tabId, rec, msg) => chrome.tabs.sendMessage(tabId, msg, { frameId: rec?.frame ?? 0 }).catch(() => null);
/** Scrubs what stands in the message box now (typed text too) and swaps each value found for its placeholder. */
async function scrubBox(tabId, rec, s) {
  const box = await inPage(tabId, rec, { type: 'box-read' });
  if (!box?.text) return { box: 'none' };
  const found = s.detect ? await detect(box.text) : [];
  const { r, guesses } = scrubFor(rec, box.text, s, found);
  await keepRecord(tabId, rec, r);
  const edits = r.spans.map((x) => ({ start: x.start, end: x.end, from: x.text, to: `[${x.id}]` }));
  const done = edits.length ? (await inPage(tabId, rec, { type: 'box-edit', edits }))?.done ?? 0 : 0;
  return { box: 'read', changed: done, missed: edits.length - done + r.gate.length, guesses: guesses.length, check: r.residual.map((x) => x.text) };
}
const TYPES = ['PERSON', 'ORG', 'PLACE', 'ADDRESS', 'ID', 'PRIVATE'];

const handlers = {
  async scrub({ msg, tabId, sender, fromPage }) {
    const s = await settings(10_000);
    // without the firm's word list the paste would go out less scrubbed than the firm asked for
    if (s.unknown) return { error: "your firm's policy has not been read yet; paste again in a moment" };
    if (!s.enabled) return { text: msg.text, counts: {}, off: true };
    const rec = { ...await sessionOf(tabId), ...(fromPage ? {} : { frame: sender.frameId ?? 0 }) };
    let found = [];
    if (s.detect) {
      // a model that fails stops the paste: never send text less checked than the person asked for
      try { found = await detect(msg.text); } catch (e) { return { error: `the local model failed: ${e.message}` }; }
    }
    const { r, guesses } = scrubFor(rec, msg.text, s, found);
    if (s.policy === 'block' && guesses.length) {
      await chrome.storage.session.set({ [heldOf(tabId)]: { text: msg.text, found, frame: rec.frame, weak: guesses.map((e) => ({ key: e.key, type: e.type, value: r.key.map[e.id] })) } });
      return { held: true, weak: guesses.length };
    }
    await keepRecord(tabId, rec, r);
    return { text: r.text, counts: r.counts, weak: guesses.length, check: r.residual.map((x) => x.text) };
  },

  // --- from here to `words`: the panel only (PANEL below) ---
  /** What is hidden in this tab, with the real values: they are shown in the extension's own page, never in the site's. */
  async hidden({ tabId }) {
    const s = await settings(), rec = await sessionOf(tabId), held = await stored(heldOf(tabId));
    const entities = rec?.session?.entities ?? [], firm = firmKeys(s, entities);
    return {
      values: entities.map((e) => ({ id: e.id, type: e.type, value: rec.key.map[e.id], kept: !!rec.keep?.includes(e.key), firm: firm.has(e.key), listed: !!keepWord(e) })),
      check: rec?.check ?? [], held: held?.weak ?? [],
      own: s.own, firmWords: parseTermList(s.firm).length,
    };
  },
  async unhide({ msg, tabId }) {
    const s = await settings(), rec = await sessionOf(tabId);
    const e = rec?.session.entities.find((x) => x.id === msg.id);
    if (!e) return { error: 'That value is not in this tab any more.' };
    if (s.unknown || firmKeys(s, [e]).size) return { error: "This word is on your firm's list, so it stays hidden." };
    const next = { ...rec, keep: [...new Set([...(rec.keep ?? []), e.key])] };
    await chrome.storage.session.set({ [keyOf(tabId)]: next });
    if (msg.always) {
      const own = keepWord(e) && setWord(s.own, keepWord(e), 'KEEP');
      if (own) await chrome.storage.local.set({ terms: own });
    }
    // the message box holds the placeholder: the person asked for the word itself
    const box = await inPage(tabId, next, { type: 'box-read' }), to = rec.key.map[e.id];
    const edits = [...(box?.text ?? '').matchAll(new RegExp(`\\[${e.id}\\]`, 'g'))].map((m) => ({ start: m.index, end: m.index + m[0].length, from: m[0], to }));
    const done = edits.length ? (await inPage(tabId, next, { type: 'box-edit', edits }))?.done ?? 0 : 0;
    return { changed: done, missed: edits.length - done };
  },
  async rehide({ msg, tabId }) {
    const s = await settings(), rec = await sessionOf(tabId);
    const e = rec?.session.entities.find((x) => x.id === msg.id);
    if (!e) return { error: 'That value is not in this tab any more.' };
    const own = dropWord(s.own, new Set([e.key]), (t) => t === 'KEEP');
    if (own !== s.own) await chrome.storage.local.set({ terms: own });
    // the word goes to this tab's own list: a value the rules alone would not find again is still hidden
    const word = keepWord(e), hide = word ? [...(rec.hide ?? []), { word, type: e.type }] : rec.hide;
    return scrubBox(tabId, { ...rec, keep: (rec.keep ?? []).filter((k) => k !== e.key), hide }, await settings());
  },
  async hide({ msg, tabId }) {
    const word = String(msg.word ?? '').replace(/\s+/g, ' ').trim(), type = TYPES.includes(msg.kind) ? msg.kind : 'PRIVATE';
    if (word.length < 2 || word.length > 200) return { error: 'Write a word or a name of 2 to 200 characters.' };
    const s = await settings(), rec = await sessionOf(tabId), keys = keepKeys(word);
    // a KEEP line for the word goes, or the list would still say to leave it in
    const own = msg.always ? setWord(s.own, word, type) ?? s.own : dropWord(s.own, keys, (t) => t === 'KEEP');
    if (own !== s.own) await chrome.storage.local.set({ terms: own });
    const next = { ...rec, keep: (rec?.keep ?? []).filter((k) => !keys.has(k)), hide: [...(rec?.hide ?? []).filter((t) => t.word !== word), { word, type }],
      check: (rec?.check ?? []).filter((c) => c.text.toLowerCase() !== word.toLowerCase()) };
    await chrome.storage.session.set({ [keyOf(tabId)]: { session: { entities: [] }, key: { version: 1, map: {} }, ...next } });
    return scrubBox(tabId, next, await settings());
  },
  async box({ tabId }) {
    const s = await settings(10_000);
    if (s.unknown) return { error: "your firm's policy has not been read yet; try again in a moment" };
    return scrubBox(tabId, await sessionOf(tabId), s);
  },
  /** The held paste, looked at: `leave` are the values (by key) to leave in; the others are hidden. */
  async release({ msg, tabId }) {
    const s = await settings(10_000), held = await stored(heldOf(tabId));
    if (!held) return { error: 'No paste is held in this tab.' };
    if (s.unknown) return { error: "your firm's policy has not been read yet; try again in a moment" };
    const rec = { ...await sessionOf(tabId), frame: held.frame }, seen = held.weak.map((w) => w.key);
    rec.ok = [...new Set([...(rec.ok ?? []), ...seen])];
    rec.keep = [...new Set([...(rec.keep ?? []).filter((k) => !seen.includes(k)), ...seen.filter((k) => msg.leave?.includes(k))])];
    const { r, guesses } = scrubFor(rec, held.text, s, held.found);
    if (guesses.length) { // the lists changed since: more to look at
      await chrome.storage.session.set({ [heldOf(tabId)]: { ...held, weak: [...held.weak, ...guesses.map((e) => ({ key: e.key, type: e.type, value: r.key.map[e.id] }))] } });
      return { error: 'There is more to look at now.' };
    }
    // what they left in is listed with the words left in, so it can still be hidden
    rec.check = [...(rec.check ?? []), ...held.weak.filter((w) => rec.keep.includes(w.key)).map((w) => ({ text: w.value, type: w.type }))];
    await keepRecord(tabId, rec, r);
    await chrome.storage.session.remove(heldOf(tabId));
    const typed = (await inPage(tabId, rec, { type: 'box-type', text: r.text }))?.ok === true;
    return { typed, text: r.text };
  },
  async discard({ tabId }) { await chrome.storage.session.remove(heldOf(tabId)); return { ok: true }; },
  async words({ msg }) { await chrome.storage.local.set({ terms: String(msg.list ?? '').slice(0, 200_000) }); return { ok: true }; },
};
const PANEL = new Set(['hidden', 'unhide', 'rehide', 'hide', 'box', 'release', 'discard', 'words']);

startPolicies();

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.target === 'offscreen') return; // for the offscreen page, not for this listener
  (async () => {
    // only our own content scripts (in a tab) and our own pages may ask
    if (sender.id !== chrome.runtime.id) return reply({ error: 'refused' });
    // a content script speaks for its own tab; only the extension's own pages (the panel) may name a tab
    const fromPage = !!sender.url?.startsWith(chrome.runtime.getURL(''));
    if (/^polic(?:y|ies)/.test(msg.type)) return reply(await policyMessage(msg, sender, fromPage));
    const tabId = fromPage ? msg.tabId : sender.tab?.id;
    if (tabId == null) return reply({ error: 'no tab' });
    if (PANEL.has(msg.type) && !fromPage) return reply({ error: 'refused' });
    if (Object.hasOwn(handlers, msg.type)) return reply(await inTurn(tabId, () => handlers[msg.type]({ msg, tabId, sender, fromPage })));
    if (msg.type === 'restore') {
      const prev = await sessionOf(tabId);
      if (!prev) return reply({ text: msg.text, restored: 0 });
      const ids = new Set(Object.keys(prev.key.map));
      const found = placeholders(msg.text);
      return reply({ text: restore(msg.text, prev.key), restored: found.filter((id) => ids.has(id)).length, invented: [...new Set(found.filter((id) => !ids.has(id) && /^[A-Z_]+_\d+$/.test(id) && /^(?:PERSON|ORG|EMAIL|PHONE|ACCOUNT|ADDRESS|PLACE|ID|ROUTING|CARD|SSN|PRIVATE|HANDLE|URL|IBAN)_/.test(id)))] });
    }
    if (msg.type === 'status') {
      const s = await settings();
      const prev = await sessionOf(tabId);
      const pending = await stored(heldOf(tabId));
      return reply({ ...s, terms: undefined, firm: undefined, own: undefined, agree: fromPage ? await agreeOn() : undefined, hidden: prev?.session.entities.filter((e) => !prev.keep?.includes(e.key)).length ?? 0, pending: pending?.weak.length ?? 0 });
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
      await chrome.storage.session.remove([keyOf(tabId), heldOf(tabId)]);
      return reply({ ok: true });
    }
    reply({ error: 'unknown' });
  })().catch((e) => reply({ error: e.message })); // no answer would leave the paste, or the panel, waiting
  return true;
});

chrome.tabs?.onRemoved.addListener((tabId) => chrome.storage.session.remove([keyOf(tabId), heldOf(tabId)]));
