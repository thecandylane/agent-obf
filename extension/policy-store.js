// The terms and privacy policies the person's sites showed: off until they turn it on in the panel. The list stays in
// this browser (chrome.storage.local): address, a fingerprint of the text, the clauses found and when. It says which
// sites were visited, so nothing is noted in private windows, and "Forget all" empties it.
import { flagsIn, readsLikePolicy, fingerprint, noted, isDue, capped, policyLinks, MAX_TEXT } from './policies.js';

const SCRIPT = { id: 'agree', js: ['agree.js'], matches: AGREE_SITES, runAt: 'document_idle', allFrames: false };
const read = async () => (await chrome.storage.local.get('policies')).policies ?? {};
let turn = Promise.resolve(); // one change of the list at a time
const inTurn = (f) => { const p = turn.then(f); turn = p.catch(() => {}); return p; };

/** On only while the person wants it and the browser still allows it: access can be taken back in its own settings. */
export async function agreeOn() {
  const { agree } = await chrome.storage.local.get('agree');
  return agree === true && await chrome.permissions.contains({ origins: AGREE_SITES });
}
async function badge() {
  const n = await agreeOn() ? Object.values(await read()).filter((e) => e.unseen).length : 0;
  await chrome.action.setBadgeText({ text: n ? String(n) : '' });
}
const sync = () => inTurn(async () => {
  const on = await agreeOn(), there = (await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT.id] })).length > 0;
  if (on && !there) await chrome.scripting.registerContentScripts([SCRIPT]);
  if (!on && there) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT.id] });
  await badge();
});
export function startPolicies() {
  chrome.permissions.onAdded.addListener(sync);
  chrome.permissions.onRemoved.addListener(sync);
  sync().catch(() => {});
}
const change = (f) => inTurn(async () => {
  const all = await read();
  const next = await f(all) ?? all;
  await chrome.storage.local.set({ policies: capped(next) });
  await badge();
});

export async function policyMessage(msg, sender, fromPage) {
  if (fromPage) {
    if (msg.type === 'policies') return { on: await agreeOn(), list: Object.values(await read()) };
    if (msg.type === 'policies-on') { await chrome.storage.local.set({ agree: msg.on === true }); await sync(); return { on: await agreeOn() }; }
    if (msg.type === 'policies-seen') { await change((all) => { for (const e of Object.values(all)) Object.assign(e, { unseen: false, fresh: [] }); }); return { ok: true }; }
    if (msg.type === 'policies-forget') { await change(() => ({})); return { ok: true }; }
    return { error: 'unknown' };
  }
  // a page's own frame at the top of a normal tab, speaking for its own site
  if (!sender.tab || sender.tab.incognito || sender.frameId !== 0 || !await agreeOn()) return { error: 'refused' };
  const here = new URL(sender.url), at = Date.now();
  if (msg.type === 'policy-links') {
    const due = [];
    await change((all) => {
      for (const l of policyLinks((msg.links ?? []).map((x) => ({ text: x.title, url: x.url })))) {
        if (new URL(l.url).origin === here.origin) { if (isDue(all[l.url], at)) due.push(l); }
        // another site's page can't be read from this one: listed, and read when it is opened
        else all[l.url] ??= noted(null, { ...l, site: here.hostname, at: 0 });
      }
    });
    return { due };
  }
  if (msg.type === 'policy') {
    const [l] = policyLinks([{ text: 'terms', url: String(msg.url) }]); // a clean http(s) address
    if (!l || new URL(l.url).origin !== here.origin || !['page', 'fetch'].includes(msg.how)) return { error: 'refused' };
    const text = String(msg.text ?? '').slice(0, MAX_TEXT), ok = readsLikePolicy(text);
    const hash = ok ? await fingerprint(text) : null, flags = ok ? flagsIn(text) : [];
    await change((all) => {
      const prev = all[l.url];
      all[l.url] = noted(prev, { url: l.url, site: prev?.site ?? here.hostname, title: String(msg.title || prev?.title || l.url).slice(0, 80), how: msg.how, hash, flags, at });
    });
    return { ok: true };
  }
  return { error: 'unknown' };
}
