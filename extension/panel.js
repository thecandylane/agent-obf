import { MODEL } from './model-file.js';
import { consentFor } from '../src/feedback.js';
// The side panel: status, the on/off switch (unless the firm locked it), and restored answers. Real values are
// shown here only, in the extension's own page, which the chat site's scripts cannot read.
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
}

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
async function access() { $('access').hidden = await chrome.permissions.contains(sites); }
$('grant').onclick = () => chrome.permissions.request(sites).then(access, access);
access();
refresh();
// keep the count current: a paste in the tab, or a switch to another tab
chrome.storage.onChanged.addListener((_, area) => { if (area === 'session') refresh(); });
chrome.tabs.onActivated.addListener(refresh);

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
