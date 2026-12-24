// Runs on every site, and only when the person turned "Terms and privacy policies" on in the panel. It finds the page's links to its
// terms and privacy policy, reads those on the same site (once a day at most, without the person's cookies), and hands
// the text to the extension, which looks for clauses worth a look. A policy on another site is read when it is opened.
import { policyLinks, readsLikePolicy, MAX_TEXT } from './policies.js';

const SKIP = /^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE|NAV|HEADER|FOOTER|FORM|SVG|IFRAME|SELECT)$/i;
function textOf(doc) {
  const read = (root) => {
    if (!root) return '';
    const walk = doc.createTreeWalker(root, 5 /* elements and text */, (n) => (n.nodeType === 1 && SKIP.test(n.nodeName) ? 2 : 1)); // 2: not it, nor what is in it
    const out = [];
    for (let size = 0; walk.nextNode() && size < MAX_TEXT;) if (walk.currentNode.nodeType === 3) { out.push(walk.currentNode.data); size += walk.currentNode.data.length; }
    return out.join(' ');
  };
  const main = read(doc.querySelector('main, article, [role="main"]'));
  return main.trim().length >= 1500 ? main : read(doc.body);
}
const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => null);

async function look() {
  if (chrome.extension?.inIncognitoContext || document.contentType !== 'text/html') return;
  const links = policyLinks([...document.links].map((a) => ({ text: a.textContent, url: a.href })));
  // the page itself, as the person sees it, when it is a policy
  const here = policyLinks([{ text: document.title, url: location.href }])[0];
  if (here) {
    const text = textOf(document);
    if (readsLikePolicy(text)) await send({ type: 'policy', url: here.url, title: document.title.slice(0, 80), how: 'page', text: text.slice(0, MAX_TEXT) });
  }
  const { due = [] } = (links.length && await send({ type: 'policy-links', links: links.filter((l) => l.url !== here?.url) })) || {};
  for (const { url, title } of due) {
    let text = '';
    try {
      const res = await fetch(url, { credentials: 'omit', redirect: 'follow' });
      if (res.ok && /html|text\/plain/.test(res.headers.get('content-type') ?? '')) text = textOf(new DOMParser().parseFromString((await res.text()).slice(0, 4_000_000), 'text/html'));
    } catch { /* not reachable from here: it is read when it is opened */ }
    await send({ type: 'policy', url, title, how: 'fetch', text: readsLikePolicy(text) ? text.slice(0, MAX_TEXT) : '' });
  }
}
// a page that builds itself has no links yet
setTimeout(look, 1500);
