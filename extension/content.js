// Runs on the chat sites, in every frame (an editor in a frame, or in one the page writes itself). It catches a paste
// or a drop into the message box before the page sees it, asks the extension to scrub it, and types the scrubbed text
// in instead. It never holds the key, and the only real value it writes into the page is one the person chose in the
// panel to leave in: restored answers appear only in the extension's own panel, where the site's scripts can't read them.
// Every field the browser pastes text into. A paste whose target is none of these (a closed shadow root's host, a
// custom editor) is still stopped and scrubbed: the guard fails closed, and the text is typed where the focus is.
const NOT_TEXT = /^(?:button|checkbox|color|file|hidden|image|radio|range|reset|submit)$/;
const editable = (el) => el && (el.isContentEditable || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !NOT_TEXT.test(el.type))
  || el.getAttribute?.('role') === 'textbox');

function toast(text, kind) {
  const host = document.createElement('div');
  const root = host.attachShadow({ mode: 'closed' });
  const box = document.createElement('div');
  box.textContent = text;
  box.setAttribute('role', 'status');
  box.style.cssText = `position:fixed;z-index:2147483647;right:16px;bottom:16px;max-width:360px;padding:10px 14px;border-radius:10px;font:13px/1.4 system-ui,sans-serif;box-shadow:0 4px 18px rgba(0,0,0,.18);${kind === 'warn' ? 'background:#fdf0d2;color:#7a4b00;border:1px solid #e8bd5c' : 'background:#dcf3e6;color:#0d5c3c;border:1px solid #9fd9b9'}`;
  root.append(box);
  document.documentElement.append(host);
  setTimeout(() => host.remove(), 4200);
}

/** Hands the editor the scrubbed text as a paste of its own; says whether the editor took it. */
function pasteInto(target, text) {
  // Chrome reads clipboardData; Firefox ignores it and takes dataType and data
  const data = new DataTransfer(); data.setData('text/plain', text);
  return !target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, dataType: 'text/plain', data: text, bubbles: true, cancelable: true, composed: true }));
}

/** Types the text in where the paste happened; says whether it got there. */
function insert(target, text, range) {
  // no field the guard knows (a closed shadow root, an email or number input): type through the focused editor
  if (!target || (!target.isContentEditable && typeof target.selectionStart !== 'number')) {
    if (document.execCommand('insertText', false, text)) return true;
    toast('agent-obf scrubbed this paste but could not type it into this field.', 'warn');
    return false;
  }
  target.focus();
  if (target.isContentEditable) {
    // put the caret back where the paste happened, then type through the editor's own input handling
    // (ProseMirror, Quill, Lexical all listen for it); a plain text node is the last resort
    const sel = getSelection();
    if (range && !target.contains(sel.anchorNode)) { sel.removeAllRanges(); sel.addRange(range); }
    // Quill loses typed-in line breaks (Firefox) and Lexical takes typed-in text twice; their own paste handling gets
    // both right. ProseMirror takes typing well, and ChatGPT and Claude turn a long paste into an attachment, whose
    // text the panel could no longer change.
    if (!target.closest('.ProseMirror') && pasteInto(target, text)) return true;
    const before = target.textContent;
    if (!document.execCommand('insertText', false, text) || target.textContent === before) {
      const r = sel.rangeCount ? sel.getRangeAt(0) : range;
      r.deleteContents(); r.insertNode(document.createTextNode(text)); r.collapse(false);
      target.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: text, bubbles: true }));
    }
  } else {
    const { selectionStart: a, selectionEnd: b } = target;
    target.setRangeText(text, a, b, 'end');
    target.dispatchEvent(new Event('input', { bubbles: true }));
  }
  return true;
}

// the HTML flavour's text; with none, its attribute values (alt, title, a link, a style's url()), which hold values too
function fromHtml(html) {
  const body = new DOMParser().parseFromString(html, 'text/html').body;
  if (body.textContent?.trim()) return body.textContent;
  return [...body.querySelectorAll('*')].flatMap((el) => [...el.attributes].map((a) => a.value)).filter((v) => v.trim() && !/^\s*data:/i.test(v)).join('\n');
}

// A drop lands where the pointer is. The selection may be the text being dragged, elsewhere on the page, so the caret
// is put at the drop point (or at the end of the field) before the scrubbed text is typed in.
function dropAt(e, target) {
  if (!target?.isContentEditable) return; // a text field types at its own caret
  const p = document.caretPositionFromPoint?.(e.clientX, e.clientY);
  const r = document.createRange();
  if (p && target.contains(p.offsetNode)) r.setStart(p.offsetNode, p.offset); else { r.selectNodeContents(target); r.collapse(false); }
  const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
}

// files are not read here: say so, unless the person turned agent-obf off
const fileNote = () => chrome.runtime.sendMessage({ type: 'status' }).then((s) => { if (s?.enabled) toast('agent-obf checks text only. This file goes to the site as it is, with every name in it.', 'warn'); }, () => {});
let lastBox = null; // the field the last paste went to
let held = null; // where a paste the policy holds was going: { target, range }

// Text arrives from outside two ways: the clipboard (paste) and a drag (drop). Both are stopped here, whatever they
// land on, and only the extension's answer is typed in, so the page never sees the original.
function guard(e, data) {
  if (!e.isTrusted) return; // a page's own synthetic paste or drop: not the person's text
  const target = e.composedPath().find(editable) ?? null;
  // a copy from some apps carries only HTML: its text is scrubbed the same way, and pasted as plain text
  const html = data?.getData('text/html');
  // a blank plain flavour (one space) must not hide text the HTML flavour would paste
  const plain = data?.getData('text/plain') ?? '';
  if (!plain.trim() && !html) { // nothing but a file (an image copied as a file): the browser pastes it as before
    if (data?.files?.length) fileNote();
    return;
  }
  // the page never sees the original, and never the HTML: stop the event here, then type in what the extension returns
  e.preventDefault();
  e.stopImmediatePropagation();
  const text = plain.trim() ? plain : fromHtml(html);
  if (!text.trim()) { toast('agent-obf pastes text only, and this paste had none.', 'warn'); return; }
  if (e.type === 'drop') dropAt(e, target);
  lastBox = target;
  const sel = getSelection();
  const range = sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
  chrome.runtime.sendMessage({ type: 'scrub', text }).then((r) => {
    if (r?.off) { insert(target, text, range); return; }
    if (r?.held) { held = { target, range }; toast(`agent-obf held this paste: ${r.weak} value(s) need a look under your firm's policy. Open the agent-obf panel.`, 'warn'); return; }
    if (!r || typeof r.text !== 'string') { toast('agent-obf could not scrub this paste, so nothing was pasted.', 'warn'); return; }
    insert(target, r.text, range);
    const n = Object.values(r.counts ?? {}).reduce((a, b) => a + b, 0);
    const check = r.check ?? [];
    const left = check.length ? ` Left in, but may be a name: ${check.slice(0, 5).join(', ')}${check.length > 5 ? ` and ${check.length - 5} more` : ''}. Check before you send.` : '';
    if (n || left) toast(`agent-obf replaced ${n} value${n > 1 ? 's' : ''}${r.weak ? `, ${r.weak} flagged as a guess` : ''}. Open the panel to see the answer with the real names.${left}`, left ? 'warn' : undefined);
  }, () => toast('agent-obf could not scrub this paste, so nothing was pasted.', 'warn'));
}
addEventListener('paste', (e) => guard(e, e.clipboardData), true);
addEventListener('drop', (e) => guard(e, e.dataTransfer), true); // a drop is a paste by another name
addEventListener('change', (e) => { const f = e.composedPath()[0]; if (e.isTrusted && f?.type === 'file' && f.files?.length) fileNote(); }, true);

// --- the message box, read and changed only when the panel asks ---
const BREAK = /^(?:P|DIV|LI|UL|OL|PRE|BLOCKQUOTE|H[1-6]|TABLE|TR|BR)$/;
/** A field's text, and where each text node starts in it; a new block or a <br> is a line break. */
function read(el) {
  if (typeof el.value === 'string') return { text: el.value, nodes: [] };
  let text = ''; const nodes = [];
  const walk = (n) => {
    if (n.nodeType === 3) { nodes.push([text.length, n]); text += n.data; return; }
    if (n !== el && BREAK.test(n.nodeName) && text && !text.endsWith('\n')) text += '\n';
    for (const c of n.childNodes) walk(c);
  };
  walk(el);
  return { text, nodes };
}
const outermost = (el) => { while (el?.isContentEditable && el.parentElement?.isContentEditable) el = el.parentElement; return el; };
const isBox = (el) => el?.isConnected && (el.isContentEditable || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && /^(?:text|search)$/.test(el.type)));
/** The message box: where the last paste went, else where the caret is, else the first field with text in it. */
function box() {
  let at = document.activeElement;
  while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
  return [lastBox, at, ...document.querySelectorAll('[contenteditable], textarea')].map(outermost).find((el) => isBox(el) && read(el).text.trim());
}
const tick = () => new Promise((r) => setTimeout(r, 20));
/** Changes pieces of the box ({ start, end, from, to }), the last first so the others stay where they are; how many it did. */
async function edit(el, edits) {
  let done = 0;
  el.focus();
  for (const { start, end, from, to } of edits.sort((a, b) => b.start - a.start)) {
    const { text, nodes } = read(el);
    if (text.slice(start, end) !== from) continue; // the person typed meanwhile
    if (typeof el.value === 'string') {
      el.setRangeText(to, start, end, 'end');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      const first = nodes.findLast(([at]) => at <= start), last = nodes.findLast(([at]) => at < end);
      const r = document.createRange();
      r.setStart(first[1], start - first[0]); r.setEnd(last[1], end - last[0]);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
      await tick(); // the editor hears of the new selection first
      document.execCommand('insertText', false, to);
      await tick();
    }
    if (read(el).text.startsWith(to, start)) done++;
  }
  return done;
}
const BOX = {
  'box-read': async () => ({ text: (box() && read(box()).text) ?? '' }),
  'box-edit': async ({ edits }) => ({ done: box() ? await edit(box(), edits) : 0 }),
  'box-type': async ({ text }) => {
    const h = held; held = null;
    if (!h || (h.target && !h.target.isConnected)) return { ok: false };
    return { ok: insert(h.target, text, h.range) };
  },
};

// the panel asks for the latest answer's text (placeholders and all); nothing real is written back
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  if (Object.hasOwn(BOX, msg.type)) { BOX[msg.type](msg).then(reply, () => reply(null)); return true; }
  if (msg.type !== 'latest-answer') return;
  const sel = String(getSelection() ?? '').trim();
  const answers = document.querySelectorAll('[data-message-author-role="assistant"], [data-assistant-markdown-root], .font-claude-response, .font-claude-message, message-content, [data-testid="assistant-message"]');
  reply({ text: sel || (answers.length ? answers[answers.length - 1].innerText : '') , from: sel ? 'selection' : answers.length ? 'answer' : 'none' });
});
