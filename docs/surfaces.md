# Surfaces: what each platform allows, and the design that follows

Checked against vendor documentation on 2026-11-25. Each rule below names its source; recheck before building, since
these APIs move.

## Word add-in

**What the platform gives** (Microsoft Learn, Word JavaScript API reference and requirement sets):

- The whole body as text (`Body.text`, WordApi 1.1) and as ranges (`Body.getRange`, `Range.getTextRanges`, 1.3).
- Search returns ranges: `Body.search` (1.1). The search text is limited to 255 characters, so long values are
  found by a shorter unique prefix and then checked.
- **Annotations** (`Paragraph.insertAnnotations` with `Word.Critique {start, length, colorScheme}`, WordApi 1.7).
  `colorScheme` includes green, and the events `onAnnotationHovered` and `onAnnotationClicked` exist (1.7). A popup
  with options needs 1.8. This is the closest native match to the green bubble and its hover card.
- Content controls (`insertContentControl`, 1.1) carry a `tag` and a `title`. They have no hover event.
- Tracked changes:
  - `changeTrackingMode`: WordApi 1.4.
  - `TrackedChange` with accept and reject: 1.6.
- The file as bytes: `Office.context.document.getFileAsync(Compressed)`. Word on the web gives only `Compressed`.
- `Application.createDocument(base64)` with `.open()` (1.3) opens a new document from bytes, with no network.

**Storage** (Microsoft Learn, persisting add-in state):

- Document settings and custom XML parts are written into the .docx and travel with it. Other add-ins can read
  custom XML parts.
- `OfficeRuntime.storage` is device storage: 10 MB per domain, which may be shared between add-ins.

**Deployment:**

- Production add-ins go through Microsoft Marketplace or the Integrated apps portal.
- Centralized Deployment needs Exchange Online and Entra ID. An on-premises-only firm is left with a SharePoint app
  catalog: XML manifest only, no Mac and no ribbon commands.
- The add-in's files must be served over HTTPS. An internal host works.
- Marketplace certification (policy 1120) requires the Microsoft-hosted `office.js` and support for Word on the web
  and Mac.
- The unified JSON manifest works on Word on the web, on Windows (Microsoft 365, version 2501 or later) and on Mac
  (16.103 or later). Older Word needs the XML manifest.

**Design:**

- **Review in the document:**
  - On WordApi 1.7 or later, each replaced span is a green annotation, and the hover card opens from
    `onAnnotationHovered`.
  - On older Word, the task pane lists the spans and selects each one in the document.
  - The document itself is not changed during review.
- **Edited copy** (built):
  1. Read the file as bytes with `getFileAsync(Compressed)`.
  2. Replace the values in those bytes (`scrubDocx`): body, headers, footers, field codes, properties and custom XML.
     Tracked changes are accepted and authors cleared.
  3. Read the copy back and refuse it if any value survived.
  4. Open it with `createDocument(base64).open()`. The original document is never edited.
- **The key:** kept in the task pane's memory only, so closing the pane forgets it. It is never kept in document
  settings, custom XML parts or content control tags or titles, all of which travel with the file. (Built this way;
  an encrypted copy in `OfficeRuntime.storage` is possible later if staff need the key across sessions.)
- **Host:** the firm's own HTTPS server or our static host; the add-in's content security policy allows no other
  origin.

## Browser extension (Chrome, Edge, Firefox)

**What the platform gives** (Chrome extension docs, MDN):

- Content scripts run in an isolated world that shares only the DOM with the page.
- The `paste` event can be cancelled; the extension then inserts its own text. A synthetic paste event has no
  default action, but an editor that handles paste itself (Quill, Lexical, Slate) reads the text it carries.
- A capturing listener sees the send click or Enter before the page's own handlers.
- `chrome.storage.session` lives in memory only and is cleared on restart. It is not exposed to content scripts by
  default, and Firefox cannot expose it (`setAccessLevel` is unsupported there).
- The Manifest V3 service worker stops after 30 seconds idle and loses its globals.
- An offscreen document (`WORKERS` reason, Chrome 109+) can host a worker. WebAssembly needs `'wasm-unsafe-eval'` in
  the extension's CSP. Remote code is not allowed.
- Firefox runs `background.scripts` as an event page, a document, and does not support `background.service_worker`.
- Enterprise:
  - `ExtensionInstallForcelist` / `ExtensionSettings` (Chrome, Edge) and `ExtensionSettings` (Firefox) force the
    install.
  - `chrome.storage.managed` with a `managed_schema` carries the admin's policy. Firefox delivers it through the
    `3rdparty` policy.

**Design:**

- **The key and the engine** live in the background:
  - Chrome: an offscreen document with a worker.
  - Firefox: the event page.

  Content scripts never hold the key. They send text to scrub and receive placeholders, or send an answer and
  receive the restored text to display.
- **Paste:** cancel the real paste, scrub, then insert the scrubbed text through the page's editor. One path serves
  every site: a paste event of its own, or typed-in text for ProseMirror (ChatGPT, Claude), which turns a long paste
  into an attachment. Any other site gets the side panel: scrub there, then copy.
- **Restore:** in the extension's side panel only. Writing real values back into the chat page would hand them to
  the site's own scripts (analytics, session recording), so the page only ever holds placeholders.
- **Terms and privacy policies** (off by default): a content script registered for every site once the person allows
  it. It reads the site's own policy pages; the list and the clause checks stay in the extension.
- **Models:** the rules always run. GLiNER-PII base (197 MB, quint8) is an opt-in download from Hugging Face at a
  pinned revision, verified by SHA-256 and stored in OPFS; it runs with onnxruntime-web on one thread (an offscreen
  document in Chrome, the event page in Firefox). onnxruntime-web's WebAssembly and the tokenizer ship with the
  extension; nothing loads from a CDN. GLiNER-PII edge (46 MB) was not used: it is token-level (a different decoder)
  and its card reports lower recall (72% against 83%).

## Gateway (Kubernetes, k3s)

**What the platform gives** (k3s docs): a Helm controller (`HelmChart` resources) and Traefik v3 by default.

**Design:**

- An OpenAI- and Anthropic-compatible proxy. It:
  - scrubs each request;
  - keeps no key at all: each request is scrubbed whole (the conversation history comes with it), and the key lives
    only until the answer is restored;
  - forwards only to configured upstreams;
  - restores the answer, including streamed answers, holding back a partial placeholder until it is complete.
- Under the `block` policy, a request with a value found on thin evidence is refused (422). Under `review`,
  it is held for a reviewer, who hides the value or leaves it as written, and can take a past choice back.
- **Packaging:**
  - a container image;
  - a Helm chart, installed on k3s through a `HelmChart` resource;
  - model weights mounted read-only from a volume populated by `agent-obf models pull`.

## Agents: MCP server and Claude Code hook

**What the platform gives:**

- **MCP TypeScript SDK v2:** `@modelcontextprotocol/server`, with `registerTool` and `registerResource`. With stdio,
  stdout is the protocol channel, so logs go to stderr.
- **Claude Code hooks** (code.claude.com/docs/en/hooks): `PreToolUse` can return `updatedInput`, which replaces the
  tool's whole input. `PostToolUse` can return `updatedToolOutput`, but output of the wrong shape is ignored and the
  original goes through. Telemetry records the original output before a `PostToolUse` hook runs.

**Design:**

- **The hook** acts on `PreToolUse` for `Read`. It scrubs the file into a session folder and returns `updatedInput`
  with `file_path` pointing at the scrubbed copy, so the original never reaches the tool or telemetry. It never uses
  `PostToolUse`.
- **The MCP server** offers `scrub_file`, `scrub_text`, `restore_to_file` (writes a new file in the session's `restored/` folder and never returns the
  values to the agent) and `session_key_path`. The key is kept per agent session on disk at 0600. A daemon that keeps
  the models loaded between calls is planned.

## Workspace window (embedded page)

The review page runs as a sandboxed iframe in a host app.

- The host names itself with `?parent=<origin>`; every message is checked against that origin. The claim counts only
  when the browser agrees that origin is the page framing this one (`location.ancestorOrigins`, else
  `document.referrer`, so the host must not frame it with `referrerpolicy="no-referrer"`), and when it is on the list
  built in with `AGENT_OBF_EMBED_ORIGINS=https://app.example.com npm run build:web`. With no list, only a page on the
  review page's own origin can embed it.
- Serve `review.html` with `Content-Security-Policy: frame-ancestors <the host origins>` (a `<meta>` CSP cannot set
  it), so no other site can frame it at all.
- **Inbound** (`postMessage`): `agent-obf:load` (text) and `agent-obf:answer`. `?policy=block&lock=1` fixes
  the policy.
- **Outbound:** `agent-obf:ready` and `agent-obf:scrubbed` (the scrubbed text, and the file name scrubbed the same way). Restored text is shown in the frame
  and never posted out.
- The key stays in the frame's memory and is never posted out.
