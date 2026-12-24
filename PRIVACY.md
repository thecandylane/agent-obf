# Privacy

agent-obf is software you run yourself. Its authors collect nothing on their own: no accounts, no background
telemetry, no analytics, no crash reports, and no servers that receive your documents or what you paste. The one
exception is feedback you choose to send (below).

## What each part does with your text

- **Command-line tool, MCP server, agent hook, daemon:** read the files you point them at and write scrubbed copies
  and keys on your own machine. Keys are written with permissions only your user can read.
- **Review page:** runs in your browser tab. Its content security policy blocks every network request.
- **Browser extension:** scrubs what you paste into the supported chat sites, inside your browser, before the site
  receives it. Keys are kept in the browser's session storage, which is cleared when the browser closes and which
  web pages cannot read. Real values are shown only in the extension's own panel, never written into the chat
  site's page. Settings and your word list stay in the browser's local storage.
  - If you turn on **Terms and privacy policies**, the extension runs on every site you visit. It reads that site's
    terms and privacy pages, fetched from the site itself without your cookies. It keeps a list in the browser's local
    storage: address, title, a fingerprint of the text, the clauses it found, and when. That list shows which sites
    you visited. It is never sent anywhere, leaves out private windows, and "Forget all" empties it.
  - If you choose to download the local model, the extension fetches one file from Hugging Face (huggingface.co
    and its download network). That request carries no text of yours. Hugging Face sees an ordinary download, as it
    would from any browser. The file is checked against a fixed fingerprint and kept in the extension's private
    storage.
- **Word add-in:** runs in Word's task pane, served from the address your firm chooses. It reads the open document
  and keeps the key in the pane's memory only. Microsoft's office.js library is loaded from Microsoft, as all Office
  add-ins require.
- **Gateway:** runs on your firm's own servers. It sends the scrubbed request to the model provider you configure,
  using your own API keys, and restores the answer. It stores no keys. Its audit log holds counts, timings and
  outcomes, never values. Requests held for review stay in its memory for up to 30 minutes. Reviewers' decisions,
  with the values they are about, are written to a file on your servers when its config names one.

## Feedback you choose to send

The command line (`agent-obf feedback`), the extension's panel and the Word pane can send a note to agent-obf's
maker. Nothing is sent until you press Send, or answer yes, after seeing the exact report.

- **Your note** is scrubbed by agent-obf on your machine before it leaves. Scrubbing misses some values, so leave
  real names out where you can.
- **Diagnostics**, which you can untick, are versions, settings and counts. Examples: the browser, the policy, and
  how many values are hidden in the tab. They never include what you pasted, your document or a found value.
- **An email address** is sent only if you type one for a reply.
- **Where it goes:** reports go to `https://schliewesystems.com/api/agent-obf/feedback` and are stored in a
  Cloudflare D1 database. Each report keeps the country Cloudflare saw it come from. Your IP address and browser
  details are not stored.
- **Firms:** a firm can hide the extension's form with the managed setting `feedback: false`.

## What leaves your control

The scrubbed text you choose to send to an AI service goes to that service, under its terms. Scrubbing replaces
what it finds, and nothing finds everything: the measured leak rates are in the README. Pseudonymised text with
context can still let a reader work out who it is about.

## Contact

Report a security problem privately through this repository's Security tab (see SECURITY.md).
