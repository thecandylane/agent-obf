// Terms of service and privacy policies: which links lead to one, what in it is worth a look, and whether it changed
// since the last visit. Text checks only, on this machine; no legal advice. No browser API here, so Node tests it.
const NAMED = /\b(?:terms|tos|t&cs?|conditions|privacy|legal notice|cookies?|eula|(?:user|licen[cs]e|service|customer|subscriber) agreement|data policy)\b/i;
const SEGMENT = /^(?:terms|tos|privacy|legal|cookies?|eula|conditions|(?:user|license|service)-agreement|data-policy)(?:[-.]|$)|[-.](?:terms|tos|privacy|eula|conditions)(?:[-.]|$)/i;

/** The policy links among a page's links ([{ text, url }]), at most `max`, each address once, without its #fragment. */
export function policyLinks(links, max = 10) {
  const out = new Map();
  for (const { text, url } of links) {
    let u;
    try { u = new URL(url); } catch { continue; }
    if (!/^https?:$/.test(u.protocol)) continue;
    u.hash = '';
    const label = String(text ?? '').replace(/\s+/g, ' ').trim();
    // a short label, or a short part of the path: "How privacy laws changed this year" is an article
    const named = label.length <= 40 && NAMED.test(label);
    if (!named && !u.pathname.split('/').some((p) => p.length <= 40 && SEGMENT.test(p.replaceAll('_', '-')))) continue;
    if (!out.has(u.href)) out.set(u.href, { url: u.href, title: (label || u.pathname).slice(0, 80) });
    if (out.size >= max) break;
  }
  return [...out.values()];
}

// Each clause: a pattern over the text with its white space collapsed. `neg`: "we do not sell your data" is no finding.
const gap = (n) => `[^.;]{0,${n}}`;
const any = (...p) => new RegExp(p.join('|'), 'gi');
export const CLAUSES = [
  { id: 'arbitration', label: 'Disputes go to arbitration, not a court', re: any('\\b(?:binding|mandatory|individual|final) arbitration\\b', `\\b(?:dispute|claim|controvers)\\w*\\b${gap(140)}\\b(?:resolved|settled|decided|submitted)\\b${gap(60)}\\barbitrat`) },
  { id: 'class-action', label: 'You give up class actions', neg: false, re: any(`\\bwaiv\\w*\\b${gap(140)}\\bclass(?:[- ]action|[- ]wide| or representative)`, `\\bclass[- ]action\\b${gap(80)}\\bwaive`, `\\b(?:not|only)\\b${gap(140)}\\b(?:plaintiff or )?class member`) },
  { id: 'sells-data', label: 'May sell your data', neg: true, re: any(`\\b(?:we|may|to)\\b${gap(60)}\\bsell\\b${gap(60)}\\b(?:personal|your) (?:data|information)`) },
  { id: 'ad-sharing', label: 'Shares data with advertisers', neg: true, re: any(`\\b(?:shar|disclos)(?:e|es|ing)\\b${gap(140)}\\b(?:advertis\\w+|marketing partners?|data brokers?)\\b`) },
  { id: 'tracking', label: 'Tracks you for ads', neg: true, re: any('\\b(?:targeted|personali[sz]ed|interest[- ]based|behaviou?ral) (?:ads?|advert\\w+)', '\\btracking technolog\\w+') },
  { id: 'biometrics', label: 'Collects biometric data', neg: true, re: any('\\bbiometric\\w*', '\\b(?:face|facial|voice)[- ]?(?:print|geometry|recognition)\\w*') },
  { id: 'location', label: 'Collects your exact location', neg: true, re: any('\\b(?:precise|exact|real[- ]time) (?:geo[- ]?)?location\\b', '\\bgeo[- ]?location\\b') },
  { id: 'keeps-data', label: 'Keeps your data with no end date', neg: true, re: any(`\\b(?:retain|keep|store)\\b${gap(100)}\\b(?:indefinitely|as long as (?:we|necessary|needed|required))\\b`) },
  { id: 'ai-training', label: 'May train AI on what you give it', neg: true, re: any(`\\btrain(?:ing)?\\b${gap(80)}\\b(?:AI|artificial intelligence|machine[- ]learning|(?:language |our )?models?|algorithms?)\\b`, `\\b(?:improve|develop)\\b${gap(60)}\\b(?:AI|artificial intelligence|machine[- ]learning) (?:models?|systems?|technolog\\w+)`) },
  { id: 'content-licence', label: 'Takes a broad licence to what you post', neg: true, re: any(`\\b(?:perpetual|irrevocable|royalty[- ]free|sublicens\\w+)\\b${gap(160)}\\blicen[sc]e\\b`, `\\blicen[sc]e\\b${gap(160)}\\b(?:perpetual|irrevocable|royalty[- ]free|sublicens\\w+)\\b`) },
  { id: 'auto-renewal', label: 'Renews on its own', neg: true, re: any('\\bauto(?:matic(?:ally)?)?[- ]?renew\\w*', '\\brenews? automatically\\b') },
  { id: 'no-refunds', label: 'No refunds', neg: false, re: any('\\bnon[- ]?refundable\\b', '\\bno refunds?\\b', `\\b(?:not|never) (?:provide|offer|issue|give)\\b${gap(30)}\\brefunds?\\b`) },
  { id: 'changes', label: 'Terms may change without notice', neg: true, re: any(`\\b(?:change|modify|amend|update|revise)\\b${gap(100)}\\b(?:at any time|without (?:prior )?notice|sole discretion)\\b`) },
  { id: 'closing', label: 'May close your account for any reason', neg: true, re: any(`\\b(?:terminate|suspend|close)\\b${gap(140)}\\b(?:any reason|no reason|without (?:prior )?(?:notice|cause)|sole discretion)\\b`) },
  { id: 'liability', label: 'Caps what it owes you', neg: false, re: any(`\\b(?:liability|liable)\\b${gap(220)}\\b(?:not exceed|exceed|limited to|greater of)\\b`) },
];
const NOT = /\b(?:not|never|no|neither|nor|without your consent|unless you)\b|n['’]t\b/i;

export const MAX_TEXT = 400_000;
const plain = (text) => String(text ?? '').slice(0, MAX_TEXT).replace(/\s+/g, ' ').trim();

/** The clauses found in a policy's text: [{ id, snippet }], each once, with the words around it. */
export function flagsIn(text) {
  const t = plain(text), out = [];
  for (const { id, re, neg } of CLAUSES) {
    for (const m of t.matchAll(re)) {
      if (neg) { // the sentence up to the end of the finding says no
        const from = Math.max(0, m.index - 120), near = t.slice(from, m.index + m[0].length); // never the whole text: a clause can come up thousands of times
        if (NOT.test(near.slice(near.lastIndexOf('. ', m.index - from) + 1).replace(/without (?:prior )?(?:notice|cause)|no reason/gi, ''))) continue;
      }
      const a = Math.max(0, m.index - 60), b = Math.min(t.length, m.index + m[0].length + 80);
      out.push({ id, snippet: `${a ? '…' : ''}${t.slice(a, b).trim()}${b < t.length ? '…' : ''}`.slice(0, 420) });
      break;
    }
  }
  return out;
}

const LEGAL = [/\bagree/i, /\bpersonal (?:data|information)\b/i, /\bliab(?:le|ility)\b/i, /\bthird[- ]part/i, /\bprivacy\b/i, /\bterms\b/i, /\bconsent\b/i, /\bgovern(?:ed|ing) (?:by|law)\b/i, /\bcookies\b/i];
/** Long enough, and worded like a policy. A page that needs JavaScript answers a fetch with next to nothing. */
export const readsLikePolicy = (text) => { const t = plain(text); return t.length >= 1500 && LEGAL.filter((r) => r.test(t)).length >= 3; };

export async function fingerprint(text) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(plain(text).toLowerCase()));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const DAY = 24 * 3600_000;
export const isDue = (entry, now) => !entry || !(now - entry.checkedAt < DAY);

/**
 * What is known of a policy after reading it once more. `read`: { url, site, title, how, hash, flags, at }, with no
 * hash when it could not be read. A fetched page and the page as shown differ in their menus, so only two readings of
 * the same kind are compared; the kind read first stays.
 */
export function noted(prev, read) {
  const { at, hash, flags, ...rest } = read;
  if (!hash) return prev?.hash ? { ...prev, checkedAt: at } : { ...rest, how: undefined, flags: [], fresh: [], checkedAt: at, unseen: false };
  if (prev?.hash && prev.how !== read.how) return prev;
  const changed = !!prev?.hash && prev.hash !== hash;
  const known = new Set(prev?.flags?.map((f) => f.id));
  return { ...prev, ...rest, hash, flags, checkedAt: at, firstAt: prev?.firstAt ?? at,
    changedAt: changed ? at : prev?.changedAt,
    // what is new in it since the last reading the person marked as seen
    fresh: changed ? [...new Set([...(prev.unseen ? prev.fresh ?? [] : []), ...flags.filter((f) => !known.has(f.id)).map((f) => f.id)])] : prev?.fresh ?? [],
    unseen: !prev?.hash || changed || !!prev.unseen };
}

/** At most `max` policies: past `each` for one site, then those already seen, then the ones read longest ago, go first. */
export function capped(all, max = 300, each = 10) {
  const list = Object.values(all);
  if (list.length <= max) return all;
  list.sort((a, b) => (!!b.unseen - !!a.unseen) || b.checkedAt - a.checkedAt);
  const of = {}, more = new Set(list.filter((e) => (of[e.site] = (of[e.site] ?? 0) + 1) > each));
  list.sort((a, b) => more.has(a) - more.has(b));
  return Object.fromEntries(list.slice(0, max).map((e) => [e.url, e]));
}
