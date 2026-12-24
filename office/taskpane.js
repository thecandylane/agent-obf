// The Word task pane. It reads the whole document (every part of the .docx), scrubs it here, marks each value in
// the body with a green annotation (Word 1.7+) or lists it (older Word), and makes a scrubbed copy as a new document. The key is held in this pane's memory
// only: never in the document's settings, custom XML parts or content controls, which travel with the file.
import { scrub, restore, weakIds, setNameLists } from '../src/index.js';
import { scrubDocx } from '../src/docx-write.js';
import { extract } from '../src/docs.js';
import { feedbackReport, sendFeedback } from '../src/feedback.js';
import names from '../data/names.json';

setNameLists(names);
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
let TEXT = '', TERMS = '', STRICT = false, NOTES = [], result = null;
const keep = new Set(); // values left as written: for the document last checked only, cleared when another text is checked
// Every placeholder this pane handed out, for any document and any choice of what to hide: none is used twice, so an
// answer written from an older copy still gets the right values back.
const ids = new Map(), key = { version: 1, map: {} };
const annotationEntity = new Map(); // annotation id → entity id
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const status = (t) => { $('status').textContent = t; };

function run() { result = scrub(TEXT, { keep: [...keep], terms: TERMS, strict: STRICT, ids }); Object.assign(key.map, result.key.map); }

// The firm's own words, as the extension and the CLI take them (one a line, 'Teche Partners = ORG' allowed): a list
// the firm serves beside this pane (terms.txt), and the person's own list from the field, kept in this pane's browser
// storage. Never in the document's settings: those travel with the file.
async function loadFirmTerms() {
  const r = await fetch('terms.txt', { cache: 'no-store' }).catch(() => null);
  if (r?.status === 404) return '';
  // a list that is there but cannot be read stops the check: a check without it would miss the firm's words
  if (!r?.ok) throw new Error('the firm\'s word list (terms.txt) did not load, so nothing was checked');
  // a server that answers every address with a page has no list
  return /^text\/plain\b/.test(r.headers.get('content-type') ?? '') ? r.text() : '';
}
const firmReady = loadFirmTerms();
firmReady.catch(() => {}); // reported by the check that needs it
let firmTerms = '';
const termsKey = () => `${Office.context.partitionKey ?? ''}agent-obf-terms`;
const allTerms = () => [firmTerms, $('terms').value].filter((t) => t?.trim()).join('\n');

async function check() {
  status('Reading the document…');
  // the whole document, as the CLI reads the .docx: body, headers, footers, footnotes, comments and properties.
  // body.text is the main story only, and the copy covers every part, so a value only in a header would pass.
  const { text, notes } = await extract(await fileBytes(), 'document.docx');
  firmTerms = await firmReady;
  if (text !== TEXT) keep.clear(); // one pane serves every document in the window: a choice made about another file is not this one's
  TEXT = text; NOTES = notes;
  TERMS = allTerms();
  STRICT = $('strict').checked;
  run();
  render();
  await mark();
  for (const id of ['found', 'send', 'back']) $(id).hidden = false;
}

function render() {
  const list = $('list'); list.replaceChildren();
  const weak = new Set(weakIds(result));
  const full = scrub(TEXT, { terms: TERMS, strict: STRICT, ids }); // everything found, so a value the user kept can be ticked again
  for (const e of full.entities) {
    const now = result.entities.find((x) => x.key === e.key);
    const li = el('li'); li.dataset.id = now?.id ?? '';
    const cb = el('input'); cb.type = 'checkbox'; cb.checked = !keep.has(e.key); cb.setAttribute('aria-label', `Hide ${e.values[0]}`);
    cb.onchange = async () => { cb.checked ? keep.delete(e.key) : keep.add(e.key); run(); render(); await mark(); };
    const lab = el('span', null); lab.append(el('span', 'chip' + (now && weak.has(now.id) ? ' weak' : ''), now?.id ?? 'kept'), ' ', e.values.join(' · '));
    li.append(cb, lab, el('span', 'meta', now && weak.has(now.id) ? 'found on thin evidence: check it' : `${e.type.toLowerCase()}`));
    list.append(li);
  }
  $('n').textContent = `(${result.entities.length})`;
  status(`${result.entities.length} value(s) to hide${weak.size ? `, ${weak.size} on thin evidence` : ''}.${TERMS ? '' : ' No word list is set, so your firm\'s own words (matters, code names) were not looked for.'}${NOTES.filter((n) => /\bread\b/.test(n)).map((n) => ` ${n[0].toUpperCase()}${n.slice(1)}.`).join('')}`);
}

/** Green annotations on every mention, paragraph by paragraph (WordApi 1.7). Older Word: the list is the review. */
async function mark() {
  if (!Office.context.requirements.isSetSupported('WordApi', '1.7')) { status($('status').textContent + ' (This Word cannot mark text; use the list.)'); return; }
  const needles = result.entities.flatMap((e) => [...new Set(e.values)].map((v) => [new RegExp(`(?<![\\p{L}\\p{N}])${reEsc(v)}(?![\\p{L}\\p{N}])`, 'gu'), e.id])).sort((a, b) => b[0].source.length - a[0].source.length);
  await Word.run(async (ctx) => {
    const paras = ctx.document.body.paragraphs;
    paras.load('items/text');
    await ctx.sync();
    // clear our earlier marks first
    const olds = paras.items.map((p) => { const a = p.getAnnotations(); a.load('id'); return a; });
    await ctx.sync();
    for (const a of olds) for (const x of a.items) if (annotationEntity.has(x.id)) x.delete();
    annotationEntity.clear();
    const pending = [];
    for (const p of paras.items) {
      const taken = new Uint8Array(p.text.length);
      const critiques = [], ids = [];
      for (const [re, id] of needles) for (const m of p.text.matchAll(re)) {
        if (taken.subarray(m.index, m.index + m[0].length).some(Boolean)) continue;
        taken.fill(1, m.index, m.index + m[0].length);
        critiques.push({ start: m.index, length: m[0].length, colorScheme: 'Green' }); ids.push(id);
      }
      if (critiques.length) pending.push([p.insertAnnotations({ critiques }), ids]);
    }
    await ctx.sync();
    for (const [res, ids] of pending) res.value.forEach((aid, i) => annotationEntity.set(aid, ids[i]));
  });
  $('clear').hidden = !annotationEntity.size;
}

async function clearMarks() {
  await Word.run(async (ctx) => {
    const paras = ctx.document.body.paragraphs; paras.load('items');
    await ctx.sync();
    const all = paras.items.map((p) => { const a = p.getAnnotations(); a.load('id'); return a; });
    await ctx.sync();
    for (const a of all) for (const x of a.items) if (annotationEntity.has(x.id)) x.delete();
    await ctx.sync();
  });
  annotationEntity.clear(); $('clear').hidden = true;
}

// the document as bytes, slice by slice (getFileAsync), never leaving this pane
function fileBytes() {
  return new Promise((resolve, reject) => Office.context.document.getFileAsync(Office.FileType.Compressed, { sliceSize: 4194304 }, (r) => {
    if (r.status !== Office.AsyncResultStatus.Succeeded) return reject(r.error);
    const file = r.value, parts = [];
    const next = (i) => file.getSliceAsync(i, (s) => {
      if (s.status !== Office.AsyncResultStatus.Succeeded) { file.closeAsync(); return reject(s.error); }
      parts.push(new Uint8Array(s.value.data));
      if (i + 1 < file.sliceCount) next(i + 1); else { file.closeAsync(); resolve(new Uint8Array(parts.flatMap((p) => [...p]))); }
    });
    next(0);
  }));
}

// the word list or Strict was changed since the check, so the list on screen is not what they ask for
const stale = () => allTerms() !== TERMS || $('strict').checked !== STRICT;

async function scrubbedCopy() {
  status('Making the copy…');
  try {
    const bytes = await fileBytes();
    // the review (and what was kept) is for the text that was checked: a document changed since then is checked again
    if ((await extract(bytes, 'document.docx')).text !== TEXT || stale()) {
      await check();
      status('The document, the word list or Strict changed since the check, so no copy was made. Look over the list again, then make the copy.');
      return;
    }
    const out = await scrubDocx(bytes, result);
    let bin = ''; for (let i = 0; i < out.length; i += 0x8000) bin += String.fromCharCode(...out.subarray(i, i + 0x8000));
    await Word.run(async (ctx) => { ctx.application.createDocument(btoa(bin)).open(); await ctx.sync(); });
    status('The scrubbed copy is open in a new window. Give that one to the AI.');
  } catch (e) { status(`No copy made: ${e.message ?? e}`); }
}

Office.onReady(() => {
  $('check').onclick = () => check().catch((e) => status(`Could not read the document: ${e.message}`));
  $('clear').onclick = () => clearMarks().catch(() => {});
  $('copydoc').onclick = scrubbedCopy;
  $('copytext').onclick = async () => {
    if (stale()) {
      try { await check(); status('The word list or Strict changed since the check, so nothing was copied. Look over the list again, then copy.'); } catch (e) { status(`Could not read the document: ${e.message}`); }
      return;
    }
    try { await navigator.clipboard.writeText(result.text); status('Copied the scrubbed text.'); } catch { status('This Word blocks the clipboard here; use Open a scrubbed copy.'); }
  };
  try { $('terms').value = localStorage.getItem(termsKey()) ?? ''; } catch {}
  $('terms').oninput = () => { try { localStorage.setItem(termsKey(), $('terms').value); } catch {} };
  try { $('strict').checked = localStorage.getItem(`${termsKey()}-strict`) === '1'; } catch {}
  $('strict').onchange = () => { try { localStorage.setItem(`${termsKey()}-strict`, $('strict').checked ? '1' : '0'); } catch {} };
  $('answer').oninput = () => { $('restored').textContent = restore($('answer').value, key); };
  // hovering a green mark points at its line in the list
  try {
    Word.run(async (ctx) => { ctx.document.onAnnotationHovered.add(async (args) => {
      const id = annotationEntity.get(args.id);
      for (const li of document.querySelectorAll('#list li')) li.classList.toggle('focus', li.dataset.id === id);
    }); await ctx.sync(); });
  } catch {}
});

// feedback: preview the exact report (the note scrubbed, counts only), then send
let fbReport = null;
const fbBuild = () => feedbackReport({ surface: 'word', version: VERSION, kind: $('fbkind').value, message: $('fbmsg').value, contact: $('fbcontact').value,
  diag: $('fbdiag').checked ? { host: globalThis.Office?.context?.diagnostics?.platform ?? 'unknown', word: globalThis.Office?.context?.diagnostics?.version ?? 'unknown', found: document.querySelectorAll('#list li').length } : null },
  (t) => scrub(t, { terms: allTerms() }).text);
for (const id of ['fbkind', 'fbmsg', 'fbcontact', 'fbdiag']) $(id).addEventListener('input', () => { $('fbsend').disabled = true; });
$('fbpreview').onclick = async () => {
  try { firmTerms = await firmReady; fbReport = fbBuild(); $('fbout').textContent = `This is exactly what will be sent:\n${JSON.stringify(fbReport, null, 2)}`; $('fbsend').disabled = false; }
  catch (e) { $('fbout').textContent = e.message; }
};
$('fbsend').onclick = async () => {
  $('fbsend').disabled = true;
  try { await sendFeedback(fbReport); $('fbout').textContent = 'Sent. Thank you.'; $('fbmsg').value = ''; } catch (e) { $('fbout').textContent = e.message; }
};
