# agent-obf

Take the names, account numbers, addresses and client names out of a document before an AI model reads it, and put
them back in the answer. The model works on `[PERSON_1]` and `[ORG_2]`; the key that links them stays on your machine.

```text
To: John Smith, CFO, Egret Energy Partners LLC            To: [PERSON_1], CFO, [ORG_1]
John, wire the retainer to routing 065000090,       →     [PERSON_1], wire the retainer to routing [ROUTING_1],
acct 1234567890. Smith asked whether we can               acct [ACCOUNT_1]. [PERSON_1] asked whether we can
model Egret's Q3 revenue ($4.2M, up 3.1%).                model [ORG_1]'s Q3 revenue ($4.2M, up 3.1%).
```

**A person has to read the result before it is sent.** agent-obf does most of the work and shows what it is unsure of,
but it misses things, on long documents most of all ([measured below](#what-it-catches-measured)). The review page and
the Word pane show every value before anything leaves; the gateway's review policy holds a request with a value it is
unsure of until a person decides. The command line and the browser extension list what they left in and doubt; read
that list, and the text.

The rules engine runs in Node or a browser with no dependencies, and makes no network requests. These parts do use the
network, each only when you use it:

- `agent-obf models pull`, and the extension's model download, fetch pinned model files from Hugging Face. No text of
  yours goes with the request.
- `--model` sends the text to an Ollama server you name, on your own machine or one you host, to find names the rules
  can't know.
- Feedback you choose to send goes to the maker, scrubbed first and shown to you in full ([PRIVACY.md](PRIVACY.md)).
- The gateway sends scrubbed requests on to the model provider you configure.
- The Word add-in loads Microsoft's office.js, as every Office add-in must.

## One memo, there and back

A made-up client memo went through the review page to ChatGPT on 2026-12-23. The page takes the names out; the answer
comes back with placeholders and gets its names again, on your machine.

![The review page: the memo with bubbles where names were, the AI's answer with placeholders, and the same answer with the real names back](docs/img/round-trip.png)

Every step is a file in [examples/round-trip](examples/round-trip): the [memo](examples/round-trip/memo.docx), exactly
[what the AI got](examples/round-trip/sent.txt), [its answer](examples/round-trip/answer.txt), and the
[answer with the names back](examples/round-trip/restored.txt). To check the last step:

```sh
node bin/agent-obf.js restore examples/round-trip/answer.txt --key examples/round-trip/key.json
```

It was not flawless. A brand in lower case, "northwynd", was missed; the page listed it as doubtful, and one click hid it.
"Spring" in the title was taken for a person, which did no harm. Amounts and dates stay in, because the answer needs them.
This is one memo; the numbers are below.

## Beside other tools

570 documents that no rule here was tuned on, run through each tool and scored by the same script. The numbers are the
share of documents where a name, company, contact detail, account or ID number, address or credential **could still be
read in full afterwards**. Lower is better.

| | Forms, letters, records | Finance documents | Email and Slack | Court cases | Long documents | Ordinary text hidden by mistake |
|---|---|---|---|---|---|---|
| **agent-obf**, rules + both models | 2.0% | 6.0% | 3.8% | 0.0% | 50.0% | 6.8% |
| agent-obf, rules only | 12.0% | 18.0% | 29.0% | 0.0% | 73.3% | 3.9% |
| OpenAI privacy-filter, alone | 62.0% | 58.0% | 43.3% | 96.7% | 100.0% | 1.1% |
| GLiNER-PII base, alone | 75.0% | 40.0% | 6.7% | 83.3% | 100.0% | 4.4% |
| DeTars-PII 3.1.1 | 44.0% | 20.0% | 15.2% | 53.3% | 100.0% | 5.4% |
| Cloakroom 1.6.1 | 36.5% | 50.0% | 41.4% | 3.3% | 100.0% | 1.9% |
| Presidio 2.2.366, companies on | 56.0% | 42.0% | 32.4% | 90.0% | 100.0% | 10.1% |
| Presidio 2.2.366, as shipped | 65.5% | 64.0% | 37.6% | 93.3% | 100.0% | 5.8% |
| LLM Guard 0.3.16, companies and addresses on | 70.5% | 45.0% | 24.3% | 26.7% | 100.0% | 2.9% |
| LLM Guard 0.3.16, as shipped | 93.0% | 78.0% | 31.9% | 90.0% | 100.0% | 1.7% |

Long documents hold about 250 such values each. agent-obf removes 96.5% of them and the next best tool 90.6%, so
something is often left, which is why a person has to read the result.

The last column is the price: agent-obf hides more ordinary text than most of the others. We made both the tool and this
test, so check it. The first two commands score the results saved in this repo; the last runs every tool again on your
machine:

```sh
uv run --with pyarrow --with pandas python eval/fetch.py    # the documents: 260 MB of public datasets, pinned
npm run compare                                             # a few seconds; no Docker, no models
npm run compare -- --run                                    # needs Docker and the two models; see "Run it yourself"
```

[What the documents are, what else was measured, and when another tool fits better](#the-comparison-in-full).

## Are the answers as good?

Hiding names is only worth it if the AI can still do the work. So the same questions were asked twice: about the real
text, and about what agent-obf would send, with the names then put back into the answer. That is 176 questions about 46
public test documents that nobody had looked at before. Every AI got every document both ways, with no tools and no hint
about placeholders.

| | Right, real names | Right, names hidden and put back |
|---|---|---|
| Claude Sonnet 5.6 | 99.4% | 96.6% |
| DeepSeek V4 Pro | 100.0% | 95.5% |
| Grok 4.7 | 97.7% | 89.2% |
| **All three** | **99.1%** | **93.8%** |

So hiding costs about 5 answers in 100 (95% range 2 to 9), and more with Grok, which more often says that something is not
in the document. Some of that cannot be helped: with the birth date hidden, no AI can work out an age. The rest is ordinary
text hidden by mistake, or one value that got two placeholders.

```sh
node eval/answers/run.mjs             # score the saved answers: a second, no AI and no account
node eval/answers/run.mjs --misses    # every question that was not answered right both times
node eval/answers/run.mjs --run       # ask again, with your own accounts
```

[How it was done, and the two rounds before it](#the-answer-test-in-full).

## Install

It runs on macOS, Linux and Windows and needs Node 20 or later. To read PDFs it needs `pdftotext`
(`brew install poppler`, `apt install poppler-utils`, or `scoop install poppler` on Windows). It is not on npm yet, so
install it from this repo:

```sh
git clone https://github.com/thecandylane/agent-obf.git && cd agent-obf
npm ci && npm link                      # puts `agent-obf` on your PATH
agent-obf models pull gliner-pii        # 197 MB, once
agent-obf models pull privacy-filter    # 917 MB, once
```

The two models are optional, but the best numbers on this page need both. Once they are pulled, `scrub`, `check`,
`review` and `scrub-dir` use them; `--detectors none` runs the rules alone.

## Use it

```sh
agent-obf scrub memo.docx --out memo.txt        # writes memo.txt and memo.docx.key.json (mode 600)
# send memo.txt to Claude, ChatGPT or anyone; save the answer as answer.txt
agent-obf restore answer.txt --key memo.docx.key.json
agent-obf review memo.docx --terms teche.txt     # the same in your browser, with a list of what may have been missed
agent-obf check memo.docx                       # list what would be replaced; writes nothing
agent-obf scrub memo.docx --out memo-safe.docx  # the same Word file, values replaced in place, formatting kept
```

The edited Word copy replaces values in the body, tables, headers, footers, footnotes, comments, charts, SmartArt and
link field codes. Text inside a picture or an embedded file is not read, and a note says how many there are. The numbers
a chart plots stay as they are. It accepts tracked changes, so deleted text goes, and clears the author, editor and
company. Names Word keeps out of sight go too: your own style names, bookmarks, picture names, mail merge settings,
document variables, macros and links to templates or data files. The copy says what the scrubbed text says, line by
line. Before it is written it is read back, every part of it, and it is refused if it holds a value the scrubbed text
does not. A picture whose bytes happen to spell a hidden name, which happens with a very short one such as Wu, is left
empty. The review page's Download button makes the same copy.

With the rules alone it was run on the 962 .docx files in the public test suites of Apache POI, LibreOffice and
python-docx, about 775 of them saved by Microsoft Word: 932 gave a copy, 10 were refused and 20 were broken files that
could not be read. No copy has an error against Word's file format that its original does not have. LibreOffice opens 925 of
the copies, and it cannot open the originals of the other 7 either. A sample memo was also opened in Google Docs. No
copy has been opened in Word itself. To try a folder of your own (the keys land in `out` too, so do not send that
folder on):

```sh
mkdir -p out && for f in folder/*.docx; do agent-obf scrub "$f" --out "out/$(basename "$f")" --key "out/$(basename "$f").json"; done
```

- **Files:** .txt, .md, .csv, .json, .eml and .html; .docx, .xlsx and .pptx, including their author, company,
  comments, tracked deletions, headers, footers, notes and link targets; .pdf through `pdftotext` (poppler). A .doc,
  .odt, .rtf or .pages file is refused with the type to save it as.
- **Your words:** `--terms words.txt` (default `~/.config/agent-obf/terms.txt`), one a line, e.g. `Teche Consulting = ORG`.
  They are found in every spelling: any case, possessive, plural, hyphenated, inside identifiers, glued into a domain.
  `Teche Consulting = KEEP` leaves a word in, everywhere, unless another line hides it.
- **A local model:** `--model qwen3:8b` asks Ollama at `--ollama` (default `http://127.0.0.1:11434`).
- **What it is unsure of:** with a local model on, words the model half suspects are left in and listed for you to
  check ("still looks identifying"). `agent-obf review` lets you hide them with a click.
- **Restoring:** `restore` reads a text, Word, Excel, PowerPoint or PDF answer and writes text. It says which
  placeholders it left as they are: those inside links, and those that are not in the key.
- **Nothing is ignored in silence:** a misspelled option, one the command does not use, an empty word list, an output
  path that is the original or its key, or a key that is already there stops the command. `--force` replaces a key.
- **Categories:** `--on dates`, `--off ids` and so on; `agent-obf --help` lists them. Dates and ages are off by
  default, because the analysis usually needs them.

As a library:

```js
import { scrub, restore } from 'agent-obf/node'; // in a browser: 'agent-obf' after setNameLists(names.json)
const r = scrub(text, { terms: 'Egret = ORG' });
r.text;      // the scrubbed text
r.key;       // { map: { PERSON_1: 'John Smith', ... } }: keep it private
restore(answer, r.key);
```

## More modes

```sh
agent-obf scrub memo.txt --surrogates          # realistic stand-ins (Claire Hebert, not [PERSON_1]); restore works the same
agent-obf scrub memo.docx --redact --out r.docx  # for good: [PERSON], no numbering, no key
tail -f app.log | agent-obf scrub - --stream --key log.key.json   # line by line, one key for the whole stream
agent-obf scrub-dir ./client --out ./client-safe --jsonl corpus.jsonl   # a folder, one key; a corpus for fine-tuning
agent-obf table survey.csv --k 5 --out survey-safe.csv --report report.json
agent-obf scan . --sarif agent-obf.sarif       # personal data in a repository; exit 1 if any, 2 if a file could not be read (pre-commit hook included)
agent-obf scrub meeting.m4a --language en      # a recording, transcribed here with whisper-base, then scrubbed
agent-obf scrub contract.pdf --redact --out redacted.pdf   # PDF redaction for good: images only, no text left
agent-obf daemon                               # keep the model detectors loaded between runs (not on Windows)
agent-obf scrub memo.txt --strict              # strict mode: every word that may be a name, at the cost of more over-hiding
```

- **Strict mode** is for when a missed name costs more than a hidden word. Every word that may be a name and is not
  an ordinary English word is hidden as `[NAME_1]`: a word written with a capital (Okonkwo, McDonald, IBM) unless
  it is a common word, and a word in lower case when it is a known first name or surname. A first name that is also
  a word (Ray, Will) is hidden inside a sentence or alone on a line; a nickname in quotes or brackets next to a name,
  and initials in front of one, go with it. Words side by side are one value, so "Maria Thibodeaux" stays one
  placeholder. The ordinary words come from SCOWL's common-word lists (`scripts/build-common-words.mjs`)
  and a short list of newer ones, such as online and login (`src/phrases.js`). Turn it on
  with `--strict`, `scrub(text, { strict: true })`, `"strict": true` in `.agent-obf.json` or the gateway's config,
  or the Strict box in the extension and the Word add-in. On the dev split it leaks a value in full in little
  more than half as many forms and finance documents, and replaces about twice as much ordinary text:

  | set | leak rate, rules only, default → strict | ordinary text replaced, default → strict |
  |---|---|---|
  | Gretel finance | 19.0% → 10.3% | 5.4% → 9.1% |
  | Nemotron-PII | 7.7% → 4.3% | 0.9% → 2.4% |
  | PrivacyBench | 26.4% → 18.4% | 2.8% → 5.2% |
  | TAB | 6.3% → 5.5% | 1.3% → 2.3% |

  Most of Gretel's remaining misses are template blanks labelled as names ("[Client Name]"). Strict mode still
  misses surnames in lower case that are on no list (okonkwo), first names that are common words written in lower
  case (ray), and surnames that are common words (Doe, Porter-Black).

- **Table mode** is for microdata. Direct identifier columns (name, email, account, address) are dropped, or turned
  into a stable `R0001` id with `--keep-ids`, and the names that stood in them are hidden in the columns that stay,
  such as notes. Quasi-identifiers (age, birth date, ZIP, sex, occupation, county) are
  coarsened step by step until every row shares those values with at least k − 1 others. Rows that still stand out
  are suppressed, up to 5%. The analysis columns stay exactly as they were, and the report gives the k reached and
  what changed. When no column was read as a quasi-identifier, k means nothing and the report says so: name such
  columns with `--quasi`. Columns are split at commas, semicolons or tabs. A row with more or fewer cells than the
  headings stops the run, since its values may stand under the wrong heading. k-anonymity does not stop inference
  when everyone in a group shares a sensitive value.
- **Surrogates** keep first and last names separately, so a model that shortens "Claire Hebert" to "Claire" still
  restores. A stand-in never repeats a word of any real value in the document. Stand-in first names are not matched
  to gender.
- **A folder** (`scrub-dir`): file and folder names are scrubbed too, and the key lists which copy came from which file.
  A name met only in the last file is hidden in the first one as well. Files it could not read, or could not copy
  safely, are listed with the reason, and the rest are still written.
- **The scanner** prints file, line, column and type, never the value, and lists the files it did not check.
- **Meetings:** transcript files from Teams, Zoom and Meet (WebVTT, SRT) are scrubbed like any text, and each
  speaker label (`<v Maria Thibodeaux>`, `Maria Thibodeaux:`) counts as a name for the whole file. A recording is
  transcribed on this machine first: `agent-obf models pull whisper-base` (77 MB), then
  `agent-obf scrub meeting.m4a --language en`. WAV is read directly; other formats need ffmpeg, or a Mac's built-in
  afconvert. Speech-to-text misspells names it has not heard ("Tibato" for "Thibodeaux"), so a word list may miss
  them; `--detectors gliner-pii` catches most of those. Whisper does not tell voices apart.
- **PDF redaction:** `agent-obf scrub in.pdf --redact --out out.pdf` blacks out every word that holds a found value
  and rebuilds the pages as images, so no text, metadata, form field, attachment or hidden text is left. It refuses
  pages with no readable text (scans), and text that is itself an image is not read. Needs poppler.

## The review page and the browser extension

- **`agent-obf review <file>`** runs the local models you have pulled and opens the review page for that document.
  - **Check these** lists words still in the text that a model half suspects are names, brands or projects. One click
    hides a word everywhere, and one leaves it in. You can also highlight any other text to hide it.
  - Words you hide are saved in your word list, so your next document hides them from the start. Give each client its
    own list with `--terms client.txt`; the file is made if it is not there. Words you leave in are saved too
    (`= KEEP`). Undoing either takes it out again.
  - The key is written beside the document when you copy or download, for `agent-obf restore` later.
  - The page is served by the command itself, to this machine only, at an address with a random token in it. It loads
    and sends nothing beyond that, and stops when you press Ctrl-C.
- **Review page as one file:** `npm run build:web` makes `dist/review.html`, one file you can open from disk or host anywhere.
  - Open a document or paste text. Every replacement is a green bubble you can hover, confirm or undo, and you can
    highlight anything that was missed.
  - Download the scrubbed text, or an audit record. The audit record lists each replacement's id, type and evidence,
    the policy and the document's hash, and holds no values.
  - Its content security policy allows no network requests at all.
  - Embed it with `review.html?parent=<your origin>`: your app sends `agent-obf:load` and receives
    `agent-obf:scrubbed`. The key never leaves the frame.
- **Browser extension (Chrome, Edge; Firefox below):** `npm run build:extension`, then load `dist/extension` unpacked.
  - Text you paste or drag into ChatGPT, Claude, Gemini, Copilot or Le Chat is scrubbed before the site sees it.
  - The answer, with the real values back, appears only in the extension's side panel, where the site's scripts
    can't read it.
  - The panel lists what is hidden in the tab, and what was left in but may be private. One click unhides a word or
    hides another. **Check the message box** does the same for text you typed instead of pasted.
  - Under the block policy, a paste it is unsure of waits in the panel until you release it or throw it away.
  - Your own word list is in the panel, with the same lines as `--terms`.
  - Keys stay in the browser's memory for that tab, and are gone when the browser closes.
  - A firm can set the policy and its word list, and lock them, through managed browser policy (`schema.json`).
    `"strict": true` there turns strict mode on for everyone; a person can also tick Strict in the panel.
  - **Terms and privacy policies** (off until you tick it; the browser then asks to allow every site): it reads the
    terms and privacy policy of the sites you visit and marks clauses worth a look, such as forced arbitration, selling
    data, keeping it with no end date or training AI on what you post. The toolbar shows a count when a policy is new or has changed. It checks
    wording and is not legal advice. The list stays in the browser and leaves out private windows. A policy kept on
    another site is read only when you open it.
- `npm run test:browser` checks both in Chromium, and the extension in Firefox when it is installed. It needs `uv` and
  Playwright's browser.

**The local model in the browser:** the panel offers GLiNER-PII, the model the holdout measured, as an opt-in
download: 197 MB, fetched once from Hugging Face at a pinned revision, checked against its SHA-256 and kept in the
extension's private storage. It runs in the browser with onnxruntime-web (an offscreen page in Chrome, the background
page in Firefox), so the check itself sends no text anywhere. It catches what the rules miss in chat, such as lowercase names
("greg at heartland said remy would call"). The first paste loads it (about 3 s), and later ones take about 0.2 s.
If it fails, the paste is stopped rather than sent less checked. The extension's own pages may connect to two places only
(`connect-src`): Hugging Face and its CDN, for that download, and schliewesystems.com, for feedback you choose to send.
With the policy watch on, the page you are visiting also fetches its own site's terms and privacy pages, without your
cookies.

**Firefox:** `npm run build:firefox` makes `dist/extension-firefox/`. To try it, open `about:debugging`, choose This
Firefox, then Load Temporary Add-on, and pick its `manifest.json`. The toolbar button opens a sidebar in place of
Chrome's side panel. Firefox 127 and later let people withhold site access; the sidebar then offers to allow it.
Firefox 140 or later is required. Mozilla's linter (`npx web-ext lint`) reports no errors, and `npm run test:browser`
runs the extension and its sidebar in a real Firefox with an empty profile.

## Word add-in

`npm run build:office -- --host https://addins.example.com` makes `dist/office/`. Serve the folder over HTTPS from
your own host, and deploy `manifest.xml` through the Microsoft 365 admin center or a SharePoint app catalog. To
sideload it for testing, follow Microsoft's guide, "Sideload Office Add-ins for testing".

- **Check this document** marks every value with a green underline in the document itself (Word API 1.7 and later).
  Older versions of Word show the same list in the pane.
- Untick a value to leave it as written; every mention follows.
- **Your firm's words** (matters, code names, clients the checks would not know) go in the pane's word list, one a
  line, as for `--terms` (`= KEEP` leaves one in). It is kept in the pane on that computer. A firm can also put a `terms.txt` beside
  `taskpane.html` on its host; every check uses both. If that file is there but does not load, nothing is checked.
- **Open a scrubbed copy** opens a new document with placeholders in place, tracked changes accepted and the author
  cleared. The document you are working in is not changed.
- Paste the AI's answer into the pane to read it with the real values back.
- The key lives in the pane's memory only. It is never written to the document's settings, custom XML parts or
  content controls, all of which travel with the file.

Tested here against a stand-in for Office.js (`test/browser/office.py`). Test it in real Word before a firm rolls it
out.

## Gateway: for a whole firm, on its own servers

`agent-obf-gateway config.json` is an OpenAI- and Anthropic-compatible proxy. Point a client's base URL at it.

- Every request is scrubbed before it leaves: text, tool results, tool inputs and tool-call arguments. The answer's
  text is restored on the way back, streamed or not. Only `/v1/chat/completions`, `/v1/messages` and
  `/v1/messages/count_tokens` are sent on.
- A tool call in an answer keeps its placeholders, because a tool can send what it is given anywhere.
  `"restoreToolCalls": true` puts the real values back there too, but never inside a web address.
- An image, a PDF or a content type it does not know stops the request, since it cannot be scrubbed. Set
  `"allowAttachments": true` to send images and files as they are; the title, file name and text beside one are
  still scrubbed.
- It stores no keys. Chat APIs resend the whole conversation each turn, so each request is scrubbed in order and
  gets the same placeholders as the turn before. The key lives in memory for one request.
- The audit log holds counts, outcome, timing and a hash of the policy, never values.
- A policy or a config field it does not know, a value of the wrong kind (`"strict": "false"`) or out of range, an
  empty word list, or an audit file it cannot open stops the start.
- Under the flag policy, the default, a guess is hidden like any other value and counted in the audit log.
- Under the block policy, a request with a guess in it is refused with HTTP 422, and nothing is sent. The firm's word
  list settles it: `Name = PERSON` hides the value, `Name = KEEP` leaves it in.
- Under the review policy, that request is held instead, and the client gets a review id. A reviewer opens the
  review page (its own port, 8788), sees each value with the scrubbed text around it, and chooses: hide it, or leave
  it as written. The choice counts for everyone, so the resent request goes through, and the same value is not
  held again. The page lists past choices, and a reviewer can take one back. Held requests stay in memory for 30
  minutes. Decisions are written at 0600 to the file named by `"decisions"`; without one, they are forgotten when the
  gateway stops.
- The review page signs reviewers in through an OIDC proxy in front of it (oauth2-proxy's `X-Forwarded-Email`,
  believed only with the shared secret the proxy injects as `X-Agent-Obf-Proxy-Secret`), or with a shared token
  for a small firm. Without either, it only listens on the machine itself.
- `"strict": true` in the config turns on strict mode for every request (see More modes).
- A last check refuses to send a request that still contains any value it replaced. It can also refuse a harmless one,
  when a hidden name turns up inside another word.

```sh
docker build -t agent-obf-gateway .                     # rules only, 241 MB; --build-arg MODELS=1 for model detectors
helm install gw deploy/helm/agent-obf-gateway --set config.policy=block
helm install gw deploy/helm/agent-obf-gateway --set config.policy=review --set replicas=1 \
  --set review.decisionsClaim=obf-decisions      # behind oauth2-proxy; or --set review.auth=token,review.tokenSecret=...
```

Pin the image by digest (`--set image.digest=sha256:…`, the digest the release run prints and attests): a tag
can be moved in the registry, a digest cannot. The firm's word list (`config.terms`, or your own Secret named by
`termsSecret`, key `terms.txt`) goes into a Secret mounted as a file, never the ConfigMap.

The chart runs non-root on a read-only filesystem, and its network policy allows only DNS and HTTPS out. On k3s,
`deploy/helm/k3s-helmchart.yaml` installs it through k3s's own Helm controller.

## Local model detectors

The rules know shapes and labels; two local models know names, nicknames and companies with no clue around them.

```sh
agent-obf models pull gliner-pii        # knowledgator/gliner-pii-base-v1.0, 197 MB, Apache-2.0
agent-obf models pull privacy-filter    # openai/privacy-filter, 917 MB, Apache-2.0
agent-obf scrub memo.docx --detectors gliner-pii,privacy-filter
```

Each model is pinned to a revision, and every file is checked against its SHA-256 when it is pulled. Models load
only from `~/.cache/agent-obf/models` (`AGENT_OBF_MODELS`), never from the network, and each runs in its own thread.
Whatever any detector finds is replaced; no detector can overrule another.

### The fine-tuned GLiNER (local only, opt-in)

`gliner-pii-ft` is GLiNER-PII fine-tuned to miss fewer companies and people, most of all brands and team names that
look like ordinary words. It is not published: you build it on your own machine, and `models pull` refuses it. The
stock `gliner-pii` stays the default.

```sh
python3 -m venv .venv && .venv/bin/pip install torch gliner accelerate onnx onnxruntime pyarrow pandas
.venv/bin/python -I scripts/finetune-gliner.py      # about 80 minutes on an M1 Max (MPS)
.venv/bin/python -I scripts/export-gliner-onnx.py   # writes ~/.cache/agent-obf/models/local/gliner-pii-ft
agent-obf scrub memo.docx --detectors gliner-pii-ft,privacy-filter
```

It trains for two epochs on 17,262 chunks from the train splits only: 4,000 Nemotron-PII US documents (CC-BY-4.0),
2,000 Gretel English finance documents (Apache-2.0), 150 TAB court cases (MIT), 5,000 rows of PrivacyBench's 15
generated persona sets that are not in dev (CC-BY-4.0), and 600 short sentences of job titles and product names that
must stay. It never reads the test files that dev and the holdout come from, or PrivacyBench's six human-labelled
sets. Before training, every chunk is checked against every dev document; 73 that shared half their wording with one
were dropped. Training is seeded, and the weights' `NOTICE` names each source. A rebuild on other hardware will not
match the pinned SHA-256 byte for byte; pin your own.

On dev, with the rules and privacy-filter in both runs (cut-off 0.02, chosen on dev; its scores run lower than the
stock model's). This table and the next were measured on 2026-11-30, with older rules and before the scorer became
stricter, so compare within a table, not with the numbers elsewhere on this page:

| Dev | Leak rate, stock → fine-tuned | Direct removed | Ordinary text replaced by mistake |
|---|---|---|---|
| Nemotron-PII | 1.8% → 2.0% | 99.7% → 99.6% | 3.8% → 3.4% |
| Gretel finance | 7.0% → 6.7% | 97.3% → 96.2% | 9.6% → 9.0% |
| PrivacyBench (generated labels) | 8.2% → 3.4% | 98.1% → 99.5% | 7.6% → 7.4% |
| TAB court cases | 6.3% → 4.7% | 97.3% → 98.2% | 7.4% → 6.1% |

The PrivacyBench dev documents come from the same 15 personas it trained on, so that row is optimistic. The holdout is
the honest judge. There (commit 698ad1e, stock → fine-tuned) the leak rate went from 7.7% to 6.0% on Gretel and from
36.7% to 31.4% on PrivacyBench's pages, stayed at 4.7% on TAB, and was slightly worse on Nemotron-PII (2.0% → 2.3%) and
PrivacyBench's messages (3.8% → 4.2%). It replaced no more ordinary text by mistake on any set.

### Candidate third detectors (opt-in)

Two more detectors are pinned for trying beside the default pair. Each is opt-in and none is in the browser build.

```sh
agent-obf models pull bert-base-ner      # dslim/bert-base-NER (Xenova's ONNX export), 109 MB, MIT; people and companies
agent-obf models pull gliner-pii-large   # knowledgator/gliner-pii-large-v1.0, 648 MB, Apache-2.0
agent-obf scrub memo.docx --detectors gliner-pii,privacy-filter,bert-base-ner
```

On dev, `bert-base-ner` (cut-off 0.95) added to the default pair:

| Dev | Leak rate, pair → pair + bert | Direct removed | Ordinary text replaced by mistake |
|---|---|---|---|
| Nemotron-PII | 1.8% → 1.8% | 99.7% → 99.7% | 3.8% → 3.9% |
| Gretel finance | 7.0% → 6.0% | 97.3% → 97.8% | 9.7% → 10.1% |
| PrivacyBench (generated labels) | 7.9% → 7.1% | 98.1% → 98.8% | 8.1% → 9.0% |
| TAB court cases | 5.5% → 5.5% | 97.9% → 97.9% | 7.2% → 8.4% |

It finds companies the pair misses (PrivacyBench organisations missed: 190 → 116), but it also cuts more ordinary
text and joins more different people under one placeholder (PrivacyBench: 40 → 45), so it stays opt-in. In these runs
privacy-filter read documents over 8,000 characters in overlapping pieces, so the pair's numbers differ slightly from
the table above. `gliner-pii-large` was run on 162 of the 300 Gretel documents only: there it cut leaks from 7.4% to
6.2% at the cost of 0.7 points more ordinary text replaced. It does not fit the extension's 500 MB budget.

## Agent guard: Claude Code, Codex and other agents

Put a `.agent-obf.json` in a client folder (`{}` is enough; it can name `detectors`, a `terms` file,
`categories` and `"strict": true`). Then:

- **Claude Code hook** (macOS and Linux, WSL included; on Windows itself it refuses every call, so nothing slips
  past it). When an agent reads a file in a protected folder, it reads a scrubbed copy, and the original never reaches
  the model. A search inside the folder, or from a folder above it, is refused, and a shell command that names a
  protected file asks you first. In `.claude/settings.json` (`"*"` sends every tool through
  the hook; one with no path in its input passes at once):

  ```json
  { "hooks": { "PreToolUse": [ { "matcher": "*", "hooks": [ { "type": "command", "command": "agent-obf-hook", "onFailure": "block" } ] } ] } }
  ```

  `onFailure` needs Claude Code 2.1.295 or later. Without it, a hook that is missing, crashes or runs out of time lets
  the call through. A large file takes a while: a 1 MB CSV of names about 7 seconds.

  The same person keeps the same placeholder in every file of the session. Restore an answer with `agent-obf
  restore answer.md --key ~/.cache/agent-obf/sessions/<session id>/key.json`.
- **MCP server** for any agent:

  ```sh
  claude mcp add agent-obf -- agent-obf-mcp
  ```

  Its tools are `scrub_file`, `scrub_text`, `restore_to_file` and `session_key_path`. `restore_to_file` writes the
  real values to a new file in the session's `restored/` folder and never returns them to the model. A folder's config
  can add a category here, but not turn one off, since a cloned repository may bring its own.

Commit the `.agent-obf.json`. A new git work tree or `git stash -u` leaves an uncommitted one behind, and the folder is
open without it. Three things reach the model without passing the hook, because Claude Code sends them itself:

- a file you attach with `@client/memo.txt` in the prompt;
- a `CLAUDE.md` inside a protected folder;
- a file the agent wrote and you changed afterwards. Put the real names into a new file, never into the agent's draft.

Read is scrubbed; a file outside the project asks first, as it does without the hook. Grep inside a protected folder or
above one is refused; a shell command (Bash, PowerShell, Monitor) that names a protected file, runs inside a protected
folder, or reads a whole tree from above one (`grep -r`, `rg`, `find`, `tar`, `git diff`, `git show`) asks first. Any
other tool whose input names a protected file or a folder holding one (NotebookEdit, Edit, LSP, a `file://` WebFetch, an
MCP file tool) is refused; writing a new file there is allowed. A lone word in a field that is no path, such as a
search for "client", asks when a protected file or folder has that name. The hook reads one path a field: several paths
in one string, or a shell line in a tool it does not know, are not understood. Glob is allowed: it
lists file names, not contents, and those names are not scrubbed. Looking below a folder stops after 20,000 entries; a
search the hook could not finish checking asks or is refused. agent-obf's own folder (the keys) and `.agent-obf.json`
are never read, and no tool may write one (a shell command naming one asks). A `.agent-obf.json` with a field it does
not know, a value of the wrong kind, or a `terms` file that is not there refuses every read below it. The words you
hide in `~/.config/agent-obf/terms.txt` are hidden here too. `= KEEP` lines are not used, neither yours nor a folder's,
since an agent or a cloned repository could write them. File names are compared as the disk compares them, so another
letter case on a Mac is the same file.
Every `.agent-obf.json` above a file counts, and together they protect the most any one asks for: words and detectors
are joined, strict mode is on when any one turns it on, and a category is off only when every one of them turns it
off, so a config planted above or below a folder can never weaken it. A shell command that changes folder (`cd`) or
expands a name (a glob, `$PWD`, `~`, another variable) asks when the folder it could reach holds a protected folder or
agent-obf's own folder. A `terms` file must be a regular file of at most 4 MB inside the config's own folder (links
resolved); otherwise reads in that folder are refused. An agent can still reach files other ways, such as a script it
writes and runs. For a hard boundary, also deny the folder in your agent's permission settings.

Credential files are covered everywhere, with no `.agent-obf.json` needed. These are `.env` files, `.envrc`,
`.dev.vars`, `.npmrc`, `.yarnrc.yml`, `.pypirc`, `.netrc`, `.pgpass`, `.htpasswd`, `.git-credentials`, `credentials`,
SSH keys (`id_rsa`, `id_ed25519` and so on), `*.pem`, `*.key`, `*.p12`, `*.pfx`, `kubeconfig`, `.kube/config`,
`.docker/config.json`, `*.tfvars`, `*.tfstate` and `secrets` in YAML, JSON or TOML.
The agent reads them with every key, token, password and internal host name hidden, so it can still work on the
config around them. A shell command that names one asks first, and so does a Grep whose `glob` names their kind
(`*.pem`, `*.{pem,key}`). A Grep in one, or another tool that would read one, is refused; writing one is allowed. A Grep
over a whole folder can still show a line from a credential file in it.

Secrets agent-obf recognises include:
- cloud and AI provider keys: AWS, Azure, GCP, OpenAI, Anthropic, OpenRouter, Hugging Face;
- code hosting and package tokens: GitHub, GitLab, npm, PyPI;
- service tokens: Slack, Stripe, SendGrid, Shopify, DigitalOcean, Supabase, New Relic and Mailgun;
- other credentials: JWTs, private keys, password hashes, passwords inside URLs, `curl -u`, wallet recovery phrases,
  and `name = value` lines whose name says password, secret, token or key.

## How it decides

1. **Shapes:** emails, phones, SSNs and tax IDs, card numbers (checksum or card-shaped), IBANs (mod-97), routing
   numbers (ABA checksum), IP and MAC addresses, street addresses, and credentials, using ref-radar's secret rules.
2. **Labels:** anything after a label that says what it is: `Name:`, `**Client:**`, `| DOB | … |`, a column headed
   `Customer ID` (CSV, tabs, Markdown, HTML, and tables in Word, PowerPoint, Excel and PDF files), a JSON key, an XML
   tag, or a sentence like "the PIN is 4421".
3. **Names:** titles, US first names and surnames (SSA and Census public data) and given names from elsewhere
   (Wikidata), greetings and sign-offs, a message that opens or closes with a name, `LAST, FIRST`, nicknames
   (`Camille "Cam" Dubois`, `Rajesh Patel (Raj)`) as the same person, organization suffixes (Inc, LLC, Group,
   Partners…) and the words company names most often end in (Motors, Brewery, Airlines), some 4,500 well-known
   companies (Wikidata), a party a contract or court paper defines (`Cocodrie Holdings (the "Borrower")`), and
   usernames built from names. Chat in lower case counts too: a first name that is not an English word ("greg said"), and one that is
   ("mike") where what is around it says it is a name: a surname after it, "said", a possessive, a greeting, "from".
4. **Mentions:** once "Maria Thibodeaux" is found, "Maria", "Maria's" and "Thibodeaux" are the same `[PERSON_1]`.
   An email's name and domain and an acronym in parentheses are found again elsewhere. So are what a long document
   writes for a name it gave in full: initials (`M.T.`, `A. D. Thibodeaux`), an organization's acronym in capitals
   (`TCH` for Teche Clinical Hospital, `C&H`), and a short name in the table cell or bracket after it
   (`Rajesh Thibodeaux | Raj |`). A nickname ("Mike", "Mike Thibodeaux") gets the placeholder of the one person
   named in full it may stand for ("Michael Thibodeaux"); when two could be meant, it keeps its own. Nicknames come
   from Carlton Northern's list (Apache-2.0, `scripts/build-nicknames.mjs`).
5. **Folding:** every match runs on a folded copy of the text, so look-alike Cyrillic or Greek letters, full-width
   and foreign digits, odd dashes and invisible characters hide nothing. This is ported from ref-radar.
6. **The leak gate:** after replacing, every value, name part and number is looked for again in the result through
   the same folding, and replaced if it survived.

## What it catches, measured

`eval/fetch.py` builds two frozen splits from openly licensed benchmarks at pinned revisions, and `eval/splits.json`
records the hash of every file so a later run is known to test the same documents.

- **dev** (tune freely): 600 Nemotron-PII US documents (CC-BY-4.0), 300 Gretel synthetic finance documents
  (Apache-2.0), TAB's 127 dev court cases (MIT) and 645 Tonic PrivacyBench workplace messages and documents with
  generated labels (CC-BY-4.0).
- **holdout** (never tuned against): 600 other Nemotron-PII documents, 300 other Gretel documents, TAB's 127 test cases,
  and PrivacyBench's human-labelled sets: 600 email and Slack messages and 656 document pages. `eval/run.js --split
  holdout` needs a `--reason`, refuses `--misses`, and logs every run to `eval/holdout-log.jsonl`.

The headline is the **leak rate**: the share of documents where at least one direct identifier (a name, company, contact
detail, account or ID number, address or credential) can still be read in full after scrubbing. Brackets are 95% Wilson
intervals. On the holdout, last run on 2026-12-24 at commit e9b7a48:

| Holdout | Documents | Leak rate, rules only | Leak rate, rules + both local models | Any word of one left (with models) | Direct identifiers removed (with models) | Ordinary text replaced by mistake (with models) |
|---|---|---|---|---|---|---|
| Nemotron-PII forms, letters, records | 600 | 10.2% [8.0–12.8] | 1.0% [0.5–2.2] | 1.8% | 99.7% | 1.8% |
| Gretel synthetic finance | 300 | 17.0% [13.2–21.7] | 7.3% [4.9–10.9] | 8.7% | 94.7% | 7.1% |
| PrivacyBench email and Slack (human labels) | 600 | 27.5% [24.1–31.2] | 3.8% [2.6–5.7] | 4.3% | 97.4% | 2.3% |
| PrivacyBench document pages (human labels) | 656 | 66.6% [62.9–70.1] | 32.8% [29.3–36.5] | 47.7% | 95.1% | 4.8% |
| TAB court cases | 127 | 6.3% [3.2–11.9] | 5.5% [2.7–10.9] | 7.1% | 97.3% | 6.2% |

**A part of an identifier can be left where the whole is not**: the suite and postcode of an address whose street is
hidden, or "Insights" after a hidden "SocioSpark". The third column of rates counts those too. Until 2026-12-23 the scorer
took them for removed, so older runs in the log show more removed than this one does. On dev, with both models, a whole
identifier or any word of one is left in 10.7% of Gretel documents (6.7% in full), 1.2% of Nemotron-PII (0.5%), 10.5% of
PrivacyBench (7.8%) and 7.1% of TAB (5.5%). The sets count some things agent-obf leaves on purpose: template words such as
"[Your Company Address]" in Gretel, and the 's of "Mrs Bowman's" in TAB. Every other leak rate in this README is the "in
full" one unless it says otherwise.

The run before this one, on 2026-12-23, had 1.2%, 5.7%, 3.7%, 33.7% and 4.7% in full with both models, and 3.6%, 8.3%,
2.9%, 6.2% and 7.0% of ordinary text replaced, in the order of the table. So less ordinary text is hidden now, and finance
documents and court cases leak a little more. On dev that rise came from template words, a general team, a heading and
words that used to be hidden by accident. The holdout's own misses were not looked at.

**Long document pages are the weak spot: a third still leak something in full, and almost half leave some word.** One page
holds dozens of identifiers, so a single miss counts as a leak. On dev, what is left is nearly all company-side words: brands
(Simple Truth), teams (737 Supply Chain) and short codes, not people or numbers. The benchmark also counts departments
any firm has, such as Legal, as identifiers; without those, 47.6% of pages leave some word instead of 47.7%.

On dev, listing what GLiNER half suspects tells the person about some of what was missed: a miss with no note was left
in 27% of long pages instead of 53%, for about 8 notes per document. About one note in eight was a real identifier. Going
through those 45 documents client by client, hiding the right ones and keeping each client's list for the next document
brought the leak rate from 53% to 22%. That assumes a person who picks every right one. None of this was measured on the
holdout.

The two local models find what the rules can't: lowercase names and nicknames in chat, and companies with no Inc or
LLC. GLiNER's score cut-off (0.3) was chosen on the dev split, where lowering it from 0.5 roughly halved leaks for a
few more words replaced by mistake. The holdout has been run on the two models six times: at 0.5, and five times at
0.3, the last for the table above. Its misses were looked at once, on the messages, with the first version's
rules and before any of this work; no rule was tuned on them. The two models take about 0.3 seconds per document on a
laptop CPU (median), where the rules alone take 3 ms. `eval/holdout-log.jsonl` lists every holdout run and why it was made.

### The comparison in full

**The documents** (`eval/data/compare`, built by `eval/fetch.py`): 200 Nemotron-PII forms, letters and records, 100 Gretel
finance documents, 210 PrivacyBench emails and Slack messages, 30 TAB court cases and 30 long PrivacyBench documents
(22,000 characters each on average). None is in dev or the holdout. They come from the same public datasets as dev, and the
PrivacyBench ones are about the same fifteen invented people and firms, so agent-obf has some home advantage. Its rules
were settled on dev alone before the full run. Ten of the 570 had been run before that, to try the script; what agent-obf
missed in any of them was not looked at. The rules changed twice since. On 2026-12-23 the
[answer test](#are-the-answers-as-good) read 82 of these documents and found bugs, which were fixed and checked on dev, so
part of that gain may be special to these documents. On 2026-12-24 a review of the whole tool, on made-up texts and dev,
led to more fixes. agent-obf's row was 2.0%, 9.0%, 3.8%, 0.0%, 53.3% and 8.8% before the first change, and 1.5%, 7.0%,
3.8%, 0.0%, 53.3% and 7.8% before the second.

**The tools** run as their makers ship them, at the versions named, in containers with no network
([Dockerfile](eval/compare/Dockerfile), [tools.py](eval/compare/tools.py)). Presidio and LLM Guard do not look for
companies unless told to, so each has a second row with that turned on. LLM Guard ran out of memory on long texts, so over
4,000 characters its own text splitter was switched on. The two models agent-obf uses are listed alone too: the
difference is what the rules add. They ran on 2026-12-23, and agent-obf again on 2026-12-24.

Share of documents that leak: an identifier can still be read in full [95% range] · even one word of one is left:

| | Forms, letters, records | Finance documents | Email and Slack | Court cases | Long documents |
|---|---|---|---|---|---|
| **agent-obf**, rules + both models | 2.0% [1–5] · 3.5% | 6.0% [3–12] · 8.0% | 3.8% [2–7] · 5.2% | 0.0% [0–11] · 0.0% | 50.0% [33–67] · 76.7% |
| agent-obf, rules only | 12.0% [8–17] · 16.0% | 18.0% [12–27] · 27.0% | 29.0% [23–36] · 29.0% | 0.0% [0–11] · 0.0% | 73.3% [56–86] · 90.0% |
| OpenAI privacy-filter, alone | 62.0% [55–68] · 65.5% | 58.0% [48–67] · 63.0% | 43.3% [37–50] · 44.8% | 96.7% [83–99] · 96.7% | 100.0% [89–100] · 100.0% |
| GLiNER-PII base, alone | 75.0% [69–80] · 80.0% | 40.0% [31–50] · 44.0% | 6.7% [4–11] · 16.2% | 83.3% [66–93] · 86.7% | 100.0% [89–100] · 100.0% |
| DeTars-PII 3.1.1 | 44.0% [37–51] · 44.5% | 20.0% [13–29] · 25.0% | 15.2% [11–21] · 15.7% | 53.3% [36–70] · 53.3% | 100.0% [89–100] · 100.0% |
| Cloakroom 1.6.1 | 36.5% [30–43] · 40.0% | 50.0% [40–60] · 51.0% | 41.4% [35–48] · 41.9% | 3.3% [1–17] · 3.3% | 100.0% [89–100] · 100.0% |
| Presidio 2.2.366, companies on | 56.0% [49–63] · 72.5% | 42.0% [33–52] · 71.0% | 32.4% [26–39] · 33.3% | 90.0% [74–97] · 90.0% | 100.0% [89–100] · 100.0% |
| Presidio 2.2.366, as shipped | 65.5% [59–72] · 80.0% | 64.0% [54–73] · 81.0% | 37.6% [31–44] · 37.6% | 93.3% [79–98] · 93.3% | 100.0% [89–100] · 100.0% |
| LLM Guard 0.3.16, companies and addresses on | 70.5% [64–76] · 80.5% | 45.0% [36–55] · 65.0% | 24.3% [19–31] · 28.1% | 26.7% [14–44] · 90.0% | 100.0% [89–100] · 100.0% |
| LLM Guard 0.3.16, as shipped | 93.0% [89–96] · 94.0% | 78.0% [69–85] · 81.0% | 31.9% [26–38] · 32.9% | 90.0% [74–97] · 93.3% | 100.0% [89–100] · 100.0% |

Cloakroom does not aim to hide company names, and a reader may not mind them. The same without counting companies:

| | Forms, letters, records | Finance documents | Email and Slack | Court cases | Long documents |
|---|---|---|---|---|---|
| **agent-obf**, rules + both models | 2.0% · 3.5% | 4.0% · 5.0% | 0.0% · 0.0% | 0.0% · 0.0% | 3.3% · 13.3% |
| agent-obf, rules only | 11.5% · 14.0% | 13.0% · 17.0% | 13.3% · 13.3% | 0.0% · 0.0% | 36.7% · 46.7% |
| OpenAI privacy-filter, alone | 56.0% · 60.0% | 38.0% · 45.0% | 24.8% · 26.2% | 96.7% · 96.7% | 96.7% · 96.7% |
| GLiNER-PII base, alone | 75.0% · 80.0% | 34.0% · 36.0% | 2.9% · 11.4% | 83.3% · 86.7% | 100.0% · 100.0% |
| DeTars-PII 3.1.1 | 44.0% · 44.5% | 16.0% · 19.0% | 9.5% · 9.5% | 53.3% · 53.3% | 96.7% · 96.7% |
| Cloakroom 1.6.1 | 18.0% · 24.5% | 19.0% · 19.0% | 24.8% · 25.2% | 3.3% · 3.3% | 100.0% · 100.0% |
| Presidio 2.2.366, companies on | 51.5% · 70.0% | 31.0% · 65.0% | 17.1% · 17.1% | 90.0% · 90.0% | 86.7% · 96.7% |
| Presidio 2.2.366, as shipped | 55.5% · 74.0% | 34.0% · 66.0% | 18.1% · 18.1% | 93.3% · 93.3% | 96.7% · 100.0% |
| LLM Guard 0.3.16, companies and addresses on | 66.0% · 78.5% | 31.0% · 52.0% | 11.0% · 11.9% | 26.7% · 90.0% | 96.7% · 100.0% |
| LLM Guard 0.3.16, as shipped | 92.5% · 93.5% | 63.0% · 66.0% | 11.9% · 12.9% | 90.0% · 93.3% | 100.0% · 100.0% |

Ordinary text hidden by mistake, as a share of its letters and digits:

| | Forms, letters, records | Finance documents | Email and Slack | Court cases | Long documents |
|---|---|---|---|---|---|
| **agent-obf**, rules + both models | 2.2% | 8.7% | 2.8% | 8.5% | 7.3% |
| agent-obf, rules only | 1.5% | 6.6% | 0.3% | 2.3% | 4.6% |
| OpenAI privacy-filter, alone | 0.2% | 2.3% | 0.2% | 0.3% | 1.4% |
| GLiNER-PII base, alone | 0.8% | 3.0% | 2.6% | 7.4% | 4.9% |
| DeTars-PII 3.1.1 | 0.7% | 5.4% | 3.8% | 7.5% | 6.2% |
| Cloakroom 1.6.1 | 0.6% | 3.8% | 0.2% | 0.3% | 2.4% |
| Presidio 2.2.366, companies on | 2.9% | 9.8% | 5.4% | 11.3% | 12.1% |
| Presidio 2.2.366, as shipped | 1.5% | 6.8% | 4.8% | 3.4% | 7.5% |
| LLM Guard 0.3.16, companies and addresses on | 1.0% | 9.2% | 1.0% | 0.8% | 2.7% |
| LLM Guard 0.3.16, as shipped | 0.6% | 7.4% | 0.2% | 0.4% | 1.2% |

**When another tool fits better:**

- **[Cloakroom](https://github.com/shanjeevrajendran/cloakroom)** for keeping keys and personal data out of a coding agent:
  it hooks into Claude Code, Codex, Gemini CLI and Cursor, reads images and scanned PDFs (agent-obf reads no scans), and
  hides far less ordinary text by mistake. On court cases it did about as well as agent-obf.
- **[Presidio](https://github.com/data-privacy-stack/presidio)** for building your own pipeline: it is a library meant to be
  adapted, works on images, and can be set up for languages other than English. Ours is for English documents.
- **[OpenAI's privacy-filter](https://huggingface.co/openai/privacy-filter)** alone, where a hidden ordinary word costs more
  than a missed name.
- **[LLM Guard](https://github.com/protectai/llm-guard)** does more than hide personal data (prompt injection, toxicity), but
  its repository is archived, and the model its anonymizer loads by default is licensed for non-commercial use only.

**Not compared:** paid services (Google Sensitive Data Protection, AWS Comprehend, Azure AI Language, Private AI, Tonic
Textual), which need an account and would receive the text. Any tool can be added: `npm run compare -- --texts in.jsonl`
writes the texts, and `--add name=out.jsonl` scores what it found.

**Run it yourself.** The full run needs Docker with 8 GB of memory, about 12 GB of disk and an hour or two. It uses a third
of the processor and picks up where it stopped. `--limit 10` runs ten documents of each kind.

```sh
npm ci
node bin/agent-obf.js models pull gliner-pii && node bin/agent-obf.js models pull privacy-filter
npm run compare -- --run                              # or --run presidio,agent-obf --limit 10
```

At the end it prints in how many documents each tool hid the same text as in the saved run.

### The answer test in full

`eval/answers` holds the questions, every answer as it came back, and the script. The documents are public and made up
(Nemotron-PII, Gretel, PrivacyBench), picked by the order of their hash among those with 700 characters and four different
identifiers or more. Each AI set the questions for a third of the documents, from the real text, so none had a home
advantage; a second one had to agree with each answer, or the question was dropped. The questions were committed before
anything was asked. Of each four, one asks for a name, one takes two places in the document, one asks for a fact about
someone named, and one has to be worked out. A question that holds a name is hidden with the document's own key, as the
gateway does it.

The answers are marked by rule ([grade.js](eval/answers/grade.js)), the same for both. After the first run the rules were
made to accept "three" for 3, 2026-03-30 for 30 March 2026, "Gregory 'Greg' Nakamura" for Gregory Nakamura, and to tell a
blood type A+ from A-. The ranges come from resampling documents.

| Right | Documents | Questions | Real names | Hidden, before the fixes | Hidden, after the fixes |
|---|---|---|---|---|---|
| Round 1 | 48 | 179 | 98.5% | 91.6% | 93.9% |
| Round 2 | 34 | 130 | 99.2% | 91.5% | 95.6% |
| Round 3 | 46 | 176 | 99.1% | | 93.8% |

The first two rounds found bugs that no leak rate shows. A reference number such as CLM-2026-0788 hid every "2026" in the
document, so dates came back wrong. The `|` after a phone number in a table was read as a 1 and could take the next cell with
it. An address that a model found with a comma in it was not matched, and part of it stayed in. The fixes were checked on
dev, and the same questions asked again; round 3 is the one that counts, because its documents had no part in the fixes. It was asked with the code of commit 69eae33; one
rule changed since (a plain word right beside a hidden name goes with it), from dev alone.

What this does not show: round 3 has no long documents, since none were left that had not been used (in rounds 1 and 2 they
went from 91.1% to 97.0% with the fixes, against 99.0% with real names). Each question was asked once. And it tests reading, not
how well a letter or a memo is written.

**Do placeholders survive a model?** `eval/survival.js` sends scrubbed dev documents to a local model with two
ordinary tasks (summarize it; write a reply), restores each answer, and counts anything left that still looks like
a placeholder. With qwen3:8b on 46 documents (Nemotron-PII and PrivacyBench dev), every answer restored fully in
both arms: 92 of 92 with placeholders and 92 of 92 with surrogates (95% interval 96.0–100%). The model rewrote a
placeholder's form (`Person 1` for `[PERSON_1]`) in 1.1% of answers, and restore handled it. It invented no ids.
This checks that the answer comes back readable, not that the model understood who is who; and other models may
behave differently, so rerun it with the one you use.

**Nothing finds everything.** Read the result before you send it. Facts can identify someone without a name ("the
only cardiologist in Opelousas"), and no tool removes that.

## Test

```sh
npm test          # the engine, documents and model client, including look-alike and invisible-character tricks
node eval/run.js          # the dev split; --model qwen3:8b adds a local model, --misses <label> shows what it missed
node eval/run.js --check  # fails if the rules got worse than eval/baseline-dev.json
node eval/run.js --set privacybench --kind pdf,docx  # only PrivacyBench's long pages
node eval/run.js --strict # the same with strict mode on
npm run compare           # beside other tools (see "The comparison in full")
```

## License

MIT. The name lists in `data/names.json` come from the Social Security Administration's baby-name counts and the
Census Bureau's 2000 surname list, both public domain. `src/name-words.js` is built by `scripts/build-name-words.mjs`
from SCOWL's English word lists (Copyright 2000-2026 Kevin Atkinson, a permissive license) and Wikidata's given names
and companies (CC0), and `src/common-words.js` from SCOWL too. `src/nicknames.js` is built from Carlton Northern's
nickname list (github.com/carltonnorthern/nicknames, Apache-2.0), `src/companies.js` from Wikidata's companies (CC0,
`scripts/build-companies.mjs`), and `src/confusables.js` from Unicode's look-alike
table (Unicode License v3). `THIRD_PARTY_LICENSES.txt` holds their license texts and those of the libraries the browser
extension bundles, and every build carries it. The benchmark documents are not in this repo; `eval/fetch.py`
downloads them under their own licenses: Nemotron-PII (NVIDIA, CC-BY-4.0), Gretel synthetic PII finance (Apache-2.0),
TAB (Norwegian Computing Center and University of Oslo, MIT) and PrivacyBench (Tonic AI, CC-BY-4.0). The firms and
people in the tests and examples are made up, apart from some well-known companies that check the built-in list.
