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
- **Edited copy:**
  1. Turn tracking off (1.4).
  2. Replace in a copy made with `createDocument` from `getFileAsync` bytes.
  3. Clean the copy before it is offered: settings, custom XML parts, comments, tracked-change text and content
     control tags all go.
  4. The original document is never edited in place.
- **The key:** kept in `OfficeRuntime.storage`, encrypted with a non-extractable WebCrypto key. It is never kept in
  document settings, custom XML parts or content control tags or titles, all of which travel with the file.
- **Host:** the firm's own HTTPS server or our static host; the add-in's content security policy allows no other
  origin.

## Browser extension (Chrome, Edge, Firefox)

**What the platform gives** (Chrome extension docs, MDN):

- Content scripts run in an isolated world that shares only the DOM with the page.
- The `paste` event can be cancelled; the extension then inserts its own text. A synthetic paste event does not
  change the page.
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
- **Paste:** cancel the real paste, scrub, then insert the scrubbed text through the page's editor. Each supported
  site (ChatGPT, Claude, Gemini, Copilot) gets an adapter tested against that site's editor. A site without an
  adapter gets the side panel: scrub there, then copy.
- **Restore:** done in the page's view only. The site's stored conversation keeps the placeholders.
- **Models:**
  - The extension bundles the rules and GLiNER-PII edge (46 MB, quint8).
  - The privacy filter (about 0.9 GB) is offered as an optional download, verified by SHA-256.
  - Nothing loads from a CDN.

## Gateway (Kubernetes, k3s)

**What the platform gives** (k3s docs): a Helm controller (`HelmChart` resources) and Traefik v3 by default.

**Design:**

- An OpenAI- and Anthropic-compatible proxy. It:
  - scrubs each request;
  - keeps the key per conversation, encrypted;
  - forwards only to configured upstreams;
  - restores the answer, including streamed answers, holding back a partial placeholder until it is complete.
- Requests the policy flags are held for a reviewer instead of being sent.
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
- **The MCP server** offers `scrub_file`, `restore_text` and `check_file` tools. The daemon holds one key per agent
  session.

## Workspace window (embedded page)

The review page runs as a sandboxed iframe in a host app.

- **Inbound** (`postMessage`): `{type: 'load', text | file, policy}`.
- **Outbound:** `{type: 'scrubbed', text}` and `{type: 'restored', text}`.
- Origins are checked on every message.
- The key stays in the iframe's own storage and is never posted out.
