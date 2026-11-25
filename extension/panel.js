// The side panel: status, the on/off switch (unless the firm locked it), and restored answers. Real values are
// shown here only, in the extension's own page, which the chat site's scripts cannot read.
const $ = (id) => document.getElementById(id);
let tabId = null;
const send = (msg) => chrome.runtime.sendMessage({ ...msg, tabId });

async function refresh() {
  [{ id: tabId }] = await chrome.tabs.query({ active: true, currentWindow: true });
  const s = await send({ type: 'status' });
  $('enabled').checked = s.enabled; $('enabled').disabled = s.locked;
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
  const r = await chrome.tabs.sendMessage(tabId, { type: 'latest-answer' }).catch(() => null);
  if (!r?.text) { $('from').textContent = 'No answer found on this page; select it, or paste it below.'; return; }
  $('from').textContent = r.from === 'selection' ? 'from your selection' : 'from the latest answer';
  $('answer').value = r.text; restoreText(r.text);
};
$('enabled').onchange = (e) => chrome.storage.local.set({ enabled: e.target.checked }).then(refresh);
$('forget').onclick = () => send({ type: 'forget' }).then(() => { $('out').textContent = ''; refresh(); });
chrome.tabs.onActivated.addListener(refresh);

// Firefox (and Chrome, when a user limits site access) can withhold the chat sites; without them no paste is scrubbed
const sites = { origins: chrome.runtime.getManifest().content_scripts[0].matches };
async function access() { $('access').hidden = await chrome.permissions.contains(sites); }
$('grant').onclick = () => chrome.permissions.request(sites).then(access, access);
access();
refresh();
