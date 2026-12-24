import { MODEL } from './model-file.js';
import { consentFor } from '../src/feedback.js';
import { CLAUSES } from './policies.js';
// The side panel: status, the on/off switch (unless the firm locked it), what is hidden in this tab and what to do
// about it, the person's word list, restored answers, and the policies of the sites they visit. Real values are shown here only, in the extension's own page, which the chat site's scripts cannot read.
const $ = (id) => document.getElementById(id);
let tabId = null;
const send = (msg) => chrome.runtime.sendMessage({ ...msg, tabId });

async function refresh() {
  [{ id: tabId }] = await chrome.tabs.query({ active: true, currentWindow: true });
  const s = await send({ type: 'status' });
  $('enabled').checked = s.enabled; $('enabled').disabled = s.locked;
  $('strict').checked = s.strict; $('strict').disabled = s.strictByFirm;
  $('state').replaceChildren();
  const pill = document.createElement('span'); pill.className = 'pill' + (s.pending ? ' warn' : '');
  pill.textContent = s.pending ? `${s.pending} value(s) need review: paste held` : `${s.hidden} value(s) hidden in this tab`;
  $('state').append(pill, ` Policy: ${s.policy === 'block' ? 'block until reviewed' : 'mask and flag'}${s.locked ? ' (set by your firm)' : ''}.`);
  await showHidden();
}

// --- what is hidden, and what the person does about it ---
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; };
const KIND = { PERSON: 'person', ORG: 'company', PLACE: 'place', EMAIL: 'email', PHONE: 'phone', ACCOUNT: 'account', ADDRESS: 'address', ID: 'number', PRIVATE: 'private' };
const kind = (t) => KIND[t] ?? t.toLowerCase();
const row = (name, note, ...acts) => { const li = el('li'), v = el('span', '', 'v'); v.append(el('b', name), el('small', note)); li.append(v, ...acts); return li; };
const act = (label, f, about) => { const b = el('button', label); b.type = 'button'; b.setAttribute('aria-label', `${label}: ${about}`); b.onclick = f; return b; };

async function showHidden() {
  const h = await send({ type: 'hidden' });
  if (!h || h.error) return;
  $('hidden').replaceChildren(...h.values.map((v) => {
    const li = row(v.value, v.kept ? `${kind(v.type)}, sent as written` : `${kind(v.type)}, sent as [${v.id}]${v.firm ? ', on your firm’s list' : ''}`,
      ...(v.firm ? [] : [v.kept ? act('Hide again', () => run({ type: 'rehide', id: v.id }), v.value) : act('Unhide', () => run({ type: 'unhide', id: v.id, always: $('always').checked }), v.value)]));
    li.classList.toggle('in', v.kept);
    return li;
  }));
  $('hempty').hidden = h.values.length > 0;
  $('maybe').hidden = !h.check.length;
  $('left').replaceChildren(...h.check.map((c) => row(c.text, kind(c.type), act('Hide', () => run({ type: 'hide', word: c.text, kind: c.type, always: $('always').checked }), c.text))));
  $('heldcard').hidden = !h.held.length;
  $('held').replaceChildren(...h.held.map((w) => { const li = el('li'), l = el('label', '', 'v'), c = el('input'); c.type = 'checkbox'; c.checked = true; c.value = w.key; l.append(c, ' ', el('b', w.value), ` (${kind(w.type)})`); li.append(l); return li; }));
  if (document.activeElement !== $('own') && $('ownsave').disabled) $('own').value = h.own;
  $('firmwords').textContent = h.firmWords ? `Your firm’s list has ${h.firmWords} more; those stay hidden.` : '';
}
const many = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
/** Sends what the person chose and says what became of the message box. */
async function run(msg) {
  $('did').textContent = ''; // so the same words twice are still news
  const r = await send(msg);
  $('did').textContent = r?.error ? r.error
    : msg.type === 'box' && r?.box === 'none' ? 'The message box is empty, or could not be read.'
    : [r?.changed ? `Changed ${many(r.changed, 'place')} in the message box.` : msg.type === 'box' ? 'Nothing to hide in the message box.' : 'Done. It counts from the next paste.',
      r?.missed ? `${many(r.missed, 'place')} could not be changed: press “Check the message box”, or change ${r.missed === 1 ? 'it' : 'them'} by hand.` : ''].join(' ');
  await showHidden();
  return r;
}
$('box').onclick = () => run({ type: 'box' });
$('hideform').onsubmit = async (e) => { e.preventDefault(); const r = await run({ type: 'hide', word: $('word').value, kind: $('kind').value, always: $('always').checked }); if (!r?.error) $('word').value = ''; };
$('release').onclick = async () => {
  const r = await send({ type: 'release', leave: [...$('held').querySelectorAll('input:not(:checked)')].map((c) => c.value) });
  if (r.error) $('did').textContent = r.error;
  else if (r.typed) $('did').textContent = 'Pasted.';
  else { // the page moved on, or its editor takes no typing from here
    const copied = await navigator.clipboard.writeText(r.text).then(() => true, () => false);
    $('did').textContent = copied ? 'The message box is gone, so the scrubbed text is on your clipboard: paste it where you want it.' : 'The message box is gone. Paste the text again.';
  }
  refresh();
};
$('discard').onclick = () => send({ type: 'discard' }).then(refresh);
$('own').oninput = () => { $('ownsave').disabled = false; $('ownstate').textContent = 'Not saved yet.'; };
$('ownsave').onclick = async () => { await send({ type: 'words', list: $('own').value }); $('ownsave').disabled = true; $('ownstate').textContent = 'Saved. It counts from the next paste.'; };

function show(text, res) {
  const out = $('out'); out.replaceChildren();
  // mark each restored value; the restored text comes from the key, so it is plain text, never HTML
  out.textContent = res.text;
  $('invented').hidden = !res.invented?.length;
  $('invented').textContent = res.invented?.length ? `${res.invented.join(', ')}: not in the key. The model made ${res.invented.length > 1 ? 'them' : 'it'} up; check by hand.` : '';
}

async function restoreText(text) { show(text, await send({ type: 'restore', text })); }
$('answer').addEventListener('input', () => restoreText($('answer').value));
$('latest').onclick = async () => {
  // the guard runs in every frame; the answer is read from the page itself, not from a frame inside it
  const r = await chrome.tabs.sendMessage(tabId, { type: 'latest-answer' }, { frameId: 0 }).catch(() => null);
  if (!r?.text) { $('from').textContent = 'No answer found on this page; select it, or paste it below.'; return; }
  $('from').textContent = r.from === 'selection' ? 'from your selection' : 'from the latest answer';
  $('answer').value = r.text; restoreText(r.text);
};
$('enabled').onchange = (e) => chrome.storage.local.set({ enabled: e.target.checked }).then(refresh);
$('strict').onchange = (e) => chrome.storage.local.set({ strict: e.target.checked }).then(refresh);
$('forget').onclick = () => send({ type: 'forget' }).then(() => { $('out').textContent = ''; refresh(); });
chrome.tabs.onActivated.addListener(refresh);

// Firefox (and Chrome, when a user limits site access) can withhold the chat sites; without them no paste is scrubbed
const sites = { origins: chrome.runtime.getManifest().content_scripts[0].matches };
// contains() answers no in Chrome for sites that come from content_scripts, though they are granted; getAll() lists them
async function access() {
  const { origins = [] } = await chrome.permissions.getAll();
  $('access').hidden = sites.origins.every((o) => origins.includes(o)) || await chrome.permissions.contains(sites);
}
$('grant').onclick = () => chrome.permissions.request(sites).then(access, access);
access();
refresh();
// keep the count current: a paste in the tab, or a switch to another tab
chrome.storage.onChanged.addListener((c, area) => { if (area === 'session' || (area === 'local' && c.terms)) refresh(); if (area === 'local' && c.policies) showPolicies(); });
chrome.tabs.onActivated.addListener(refresh);

// --- terms and privacy policies (policy-store.js keeps the list) ---
const LABEL = Object.fromEntries(CLAUSES.map((c) => [c.id, c.label]));
const root = (host) => host.split('.').slice(-2).join('.'); // ponytail: sites under co.uk count as one here; it only sorts the list
async function showPolicies() {
  const { on, list } = await send({ type: 'policies' });
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let here = ''; try { here = root(new URL(tab.url).hostname); } catch { /* a tab whose address the panel may not see */ }
  const mine = (e) => !!here && root(e.site) === here;
  list.sort((a, b) => mine(b) - mine(a) || !!b.unseen - !!a.unseen || (b.changedAt ?? b.checkedAt) - (a.changedAt ?? a.checkedAt));
  $('agree').checked = on;
  const news = list.filter((e) => e.unseen).length;
  $('pstate').textContent = list.length ? `${many(list.length, 'document')}, ${news} new or changed.` : on ? 'Nothing yet: open a site.' : '';
  $('pacts').hidden = !list.length;
  $('policies').replaceChildren(...list.slice(0, 60).map((e) => {
    const li = el('li'), v = el('div', '', 'v'), a = el('a', e.title);
    a.href = e.url; a.target = '_blank'; a.rel = 'noreferrer';
    const when = e.unseen ? (e.changedAt ? `changed ${new Date(e.changedAt).toLocaleDateString()}` : 'new') : '';
    v.append(a, el('small', [e.site, when].filter(Boolean).join(', ')));
    if (!e.hash) v.append(el('small', 'Not read: open it once and it is.'));
    else if (!e.flags.length) v.append(el('small', 'Read; none of the usual clauses found.'));
    else {
      const d = el('details'); d.append(el('summary', many(e.flags.length, 'clause') + ' worth a look'));
      for (const f of e.flags) { const p = el('p'); p.append(el('b', `${LABEL[f.id] ?? f.id}${e.fresh.includes(f.id) ? ' (new)' : ''}. `), f.snippet); d.append(p); }
      v.append(d);
    }
    li.append(v);
    return li;
  }));
}
$('agree').onchange = async (e) => {
  const on = e.target.checked;
  // asked here, while the click still counts as the person's
  if (on && !await chrome.permissions.request({ origins: AGREE_SITES }).catch(() => false)) { e.target.checked = false; $('pstate').textContent = 'Off: the browser was not allowed to read the sites you visit.'; return; }
  await send({ type: 'policies-on', on });
  // access to every site is given back when it is turned off; the chat sites stay
  if (!on) await chrome.permissions.remove({ origins: AGREE_SITES }).catch(() => false);
  showPolicies();
};
$('pseen').onclick = () => send({ type: 'policies-seen' }).then(showPolicies);
$('pforget').onclick = () => send({ type: 'policies-forget' }).then(showPolicies);
chrome.tabs.onActivated.addListener(showPolicies);
showPolicies();

// the optional model: download once, check the SHA-256, keep it in this extension's private storage (OPFS)
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
async function modelState() {
  const { detect, model } = await chrome.storage.local.get(['detect', 'model']);
  const ready = model === MODEL.sha256;
  $('mget').hidden = ready; $('muse').disabled = !ready; $('muse').checked = ready && detect === true;
  if (ready) $('mstate').textContent = detect ? 'The local model checks every paste, in this browser only. It takes a moment on long text.' : 'The model is downloaded. Tick the box to use it.';
}
$('mget').onclick = async () => {
  $('mget').disabled = true; $('mprog').hidden = false;
  try {
    const res = await fetch(MODEL.url);
    if (!res.ok) throw new Error(`the download failed (${res.status})`);
    const buf = new Uint8Array(MODEL.bytes);
    let at = 0;
    for (const reader = res.body.getReader(); ;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (at + value.length > buf.length) throw new Error('the file is larger than the pinned model');
      buf.set(value, at); at += value.length; $('mprog').value = at / MODEL.bytes;
    }
    if (at !== MODEL.bytes || hex(await crypto.subtle.digest('SHA-256', buf)) !== MODEL.sha256) throw new Error('the file does not match the pinned model, so it was not kept');
    const fh = await (await navigator.storage.getDirectory()).getFileHandle(MODEL.file, { create: true });
    const w = await fh.createWritable(); await w.write(buf); await w.close();
    await chrome.storage.local.set({ model: MODEL.sha256, detect: true });
  } catch (e) { $('mstate').textContent = `No model: ${e.message}`; }
  $('mget').disabled = false; $('mprog').hidden = true;
  modelState();
};
$('muse').onchange = () => chrome.storage.local.set({ detect: $('muse').checked }).then(modelState);
modelState();

// feedback: preview first (the exact report, scrubbed), then send
const fb = () => ({ kind: $('fbkind').value, message: $('fbmsg').value, contact: $('fbcontact').value, diag: $('fbdiag').checked });
for (const id of ['fbkind', 'fbmsg', 'fbcontact', 'fbdiag']) $(id).addEventListener('input', () => { $('fbsend').disabled = true; });
$('fbpreview').onclick = async () => {
  const r = await send({ type: 'feedback-preview', ...fb() });
  $('fbout').textContent = r.error ?? `This is exactly what will be sent:\n${JSON.stringify(r.report, null, 2)}`;
  $('fbsend').disabled = !!r.error;
};
$('fbsend').onclick = async () => {
  $('fbsend').disabled = true;
  // Firefox: ask for the data consent first, while the click still counts as the person's (the background checks it)
  if (FIREFOX && !(await chrome.permissions.request({ data_collection: consentFor(fb()) }).catch(() => false))) {
    $('fbout').textContent = 'Not sent: Firefox was not allowed to send it.'; $('fbsend').disabled = false; return;
  }
  const r = await send({ type: 'feedback-send', ...fb() });
  $('fbout').textContent = r.error ?? 'Sent. Thank you.';
  if (!r.error) $('fbmsg').value = '';
};
send({ type: 'status' }).then((st) => { $('fb').hidden = st.feedback === false; });
