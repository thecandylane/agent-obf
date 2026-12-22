# agent-obf v2: design

Status: draft, 2026-11-25. M0 (the evaluation) is built; everything after it is the plan.

## 1. What it is

People paste client documents into AI models. agent-obf sits between the document and the model:

1. It finds what identifies a person, a company or an account: names, contact details, account and ID numbers,
   addresses, credentials, and the firm's own confidential words.
2. It shows the user what it found, as green replacements in their own document, so the user can confirm, undo or
   add to them.
3. It sends the model a copy where every value is a placeholder (`[PERSON_1]`), or a consistent fake value.
4. It puts the real values back in the model's answer.

The key that links placeholders to values never leaves the machine (or the firm's own server) that made it.

**Not goals:** anonymization in the legal sense (a reversible key means the output is pseudonymized, not anonymous);
removing what facts give away ("the only cardiologist in Opelousas"), which is reported and never claimed; a hosted
service that sees customers' documents.

## 2. How it operates

One engine, one review model and one policy model, behind every surface.

### 2.1 The loop

```text
document ──▶ scrub ──▶ review ──▶ send ──▶ model ──▶ answer ──▶ restore ──▶ user
              │          │                                       ▲
              └── key ───┴───────────── stays local ─────────────┘
```

- **Scrub** returns the scrubbed text, every replaced span with its evidence, and the key.
- **Review** happens inline, in the user's own document. The text is not rebuilt elsewhere. Each replaced value
  becomes a green bubble showing its placeholder. Hovering shows the original value, what found it, and how many
  mentions share it. The user can:
  - confirm a bubble;
  - keep the original everywhere;
  - select any text and hide it everywhere as a company, person, place or other.

  An amber dashed bubble marks a replacement made on weak evidence. An audit view shows each original in red
  strikethrough beside its green replacement.
- **Send** depends on the surface: copy to clipboard, an edited copy of the file, or nothing visible at all (the
  gateway).
- **Restore** accepts placeholders the model mangled (`Person 2`, `PERSON-2`). It marks ids the model invented
  (`[PERSON_9]` when the key has eight) instead of guessing.

The clickable prototype of the review is a single page that runs this engine. Section 8 lists the engine faults it
exposed.

### 2.2 Outputs

| Output | Who uses it | What it holds |
|---|---|---|
| Text to paste | anyone, any chat | the scrubbed text |
| Edited copy of the file | Word, CLI | the same file type with values replaced; comments, metadata and tracked changes scrubbed too |
| Invisible | gateway | the request goes out scrubbed and the answer comes back restored; the user sees nothing |
| Redline audit report | reviewer, compliance | each replacement with its evidence, the policy in force and who reviewed it; values shown only to whoever holds the key |
| Redacted copy (no key) | records requests, legal production | values removed for good; no key is written |
| Surrogate copy | demos, test data, fine-tuning sets | consistent fake values (Maria Thibodeaux becomes Claire Hebert everywhere) |

### 2.3 Policy: the firm decides what happens when the engine is unsure

The policy is a signed JSON file. A firm's admin sets it, and it is distributed the way each surface takes managed
settings (section 4). The user can make it stricter, never looser. It sets:

- which categories are on (dates and ages are off by default, because the analysis usually needs them);
- the firm's term lists (client, matter and project names, in every spelling);
- what happens to weak evidence:
  - **mask and flag** (default): weak spans are replaced and shown amber;
  - **block until reviewed**: nothing can be sent while any amber bubble is left;
- where text may be sent (the gateway enforces this; the other surfaces record it).

Every scrub records the policy's version and hash with the document's audit record. The audit record holds counts,
types and evidence, never values.

## 3. The pipeline

Each stage has one job, a typed input and output, and its own tests. Detectors are independent and run in parallel
in workers.

```text
ingest ─▶ detect (parallel) ─▶ fuse ─▶ resolve entities ─▶ decide ─▶ replace ─▶ leak gate ─▶ out
            rules                                                                (fails closed)
            terms
            privacy-filter
            GLiNER-PII
            local LLM (optional)
```

1. **Ingest:** turns a file into plain text plus a source map back to each run, cell, page or message. This is how an
   edited copy of the file is written and how the add-in finds a span in Word. It reuses today's `docs.js` (docx, xlsx,
   pptx, eml, html, pdf through pdftotext) and adds Slack and Teams exports.
2. **Detect:** each detector returns candidate spans `{start, end, type, score, detector}` and knows nothing of the
   others.
   - **rules**: today's engine (shapes with checksums, labels, name lists, folding against look-alike characters).
   - **terms**: the firm's word lists.
   - **openai/privacy-filter**: Apache-2.0, 50M active parameters, ONNX for transformers.js. It has no organization
     class.
   - **knowledgator GLiNER-PII**: Apache-2.0, ONNX. It covers organizations and labels chosen at run time.
   - **an optional local LLM** through Ollama, for what none of the others know.

   Models are pinned by revision and SHA-256, and load only from local files. nvidia/gliner-PII is not used: it was
   trained on Nemotron-PII, which is in our benchmark, and its license is not open source.
3. **Fuse:** the union of all candidates. A span is only ever added, never removed, by a later detector; published
   ensemble results show that letting one detector veto another loses recall. Overlapping spans merge, and each span
   keeps the list of detectors that found it with their scores.
4. **Resolve entities:** groups mentions into entities, so one person is one placeholder and two people never share one.
   This stage is rebuilt from scratch; the eval's `split` and `merged` counts measure it. The rules it must follow,
   each from a fault found in v1:
   - a word is an alias of an entity only if no other entity in the document has it ("Teche" in two company names
     is nobody's alias);
   - a place gazetteer is checked before first names ("Morgan City" is a place, not Morgan);
   - a town at the start of a company name is not that company ("Houma Marine Fabrication" does not hide every
     "Houma");
   - once an entity is found anywhere in a document, every mention is found, including lowercase, possessive and
     nicknames ("kev" when a Kevin is in the document);
   - in batch mode the same resolution runs across a folder, so a person keeps one placeholder across files.
5. **Decide:** gives each entity a tier from its evidence:
   - **strong**: two detectors agree, a checksum passed, it is the firm's term, or a model score is above its
     calibrated cut-off;
   - **weak**: anything else.

   The policy then maps category and tier to mask, flag or block. Calibration cut-offs are fitted on dev only.
6. **Replace:** writes placeholders or surrogates. Surrogates are drawn from the same name lists, deterministic per
   key, and checked so a fake value never collides with a real one in the document.
7. **Leak gate:** searches the output again, through the same folding, for every value, name part and number in the
   key, and replaces what survived. If anything is still found after that, the stage fails closed: the surface shows
   an error and sends nothing.

**Invariants, each locked by a test:**

- the leak gate never passes a known value;
- fuse never drops a span;
- restore never inserts a value that is not in the key;
- the engine makes no network request (only the optional LLM detector does, and only to the address it is given);
- the same input, policy and models give byte-identical output.

### 3.1 Runtime and language

- **TypeScript**, erasable syntax only, so Node 22.18+ runs the source directly in development and tests. Releases
  are built to JavaScript, because Node does not strip types from files under `node_modules`; esbuild bundles the
  browser, add-in and extension builds. Today's JavaScript is ported stage by stage as each stage is rebuilt.
- **Concurrency:** one worker per model detector (`worker_threads` in Node, Web Workers or an offscreen document in a
  browser), so a slow model never blocks rules or the UI.
- **The daemon** (`agent-obf serve`) is one local process that keeps the models loaded and serves the CLI, the MCP
  server, the agent hook and batch jobs. It listens on 127.0.0.1 or a Unix socket only.
- **Python** is used only for fetching evaluation data and for fine-tuning detectors.

## 4. Surfaces

| Surface | Engine runs | Key lives | Review | Ships as |
|---|---|---|---|---|
| Word add-in | in the add-in's web view | device storage (`OfficeRuntime.storage`), encrypted; never in the document | green annotations in the document (Word 1.7+), task-pane list on older Word, audit view | an Office add-in, deployed by the firm's admin |
| Browser extension | background: offscreen document (Chrome), event page (Firefox) | background memory; content scripts never hold it | scrub on paste; side panel; restore in the page's view | Chrome, Edge and Firefox stores; force-installed by policy |
| Gateway | the firm's server, workers | the firm's server, encrypted, per conversation | none (invisible); flagged requests held for review if the policy blocks | container image and Helm chart; runs on any Kubernetes, k3s included |
| Workspace window | the host app's sandboxed iframe | the host's local storage | the full review page | an embeddable page with a postMessage API |
| CLI | Node | a `.key.json` file, mode 600 | `check` lists findings | npm |
| MCP server + agent hook | the daemon | the daemon | none; findings logged | npm; one config line for Claude Code, Codex and others |
| Library | anywhere JavaScript runs | the caller's | the caller's | npm |

The Word add-in, the extension and the review page share one UI package. Vendor-specific limits (Office requirement
sets, Manifest V3 storage and model loading, managed policy) are in `docs/surfaces.md`.

## 5. Key custody

- A key is the placeholder-to-value map, plus each entity's aliases.
- It is encrypted at rest with AES-GCM. The encryption key is held in the OS keychain (CLI, daemon), as a
  non-extractable WebCrypto key (browser, extension, add-in), or in a Kubernetes secret (gateway).
- **Retention:** keys expire after a period the policy sets. Deleting a key makes its outputs permanently
  pseudonymous.
- **Never in the file:** no key, value or hash of a value is written into a document that could be sent.
- An audit record holds no values. To show values, a report needs the key.

## 6. Enterprise

- **No vendor in the data path.** Every surface runs on the firm's devices or servers; there is no telemetry. This
  is what makes the security review short.
- **Admin policy:** one signed policy file, delivered through:
  - Office's admin center for the add-in;
  - browser managed storage (Chrome and Edge policy, Firefox enterprise policy) for the extension;
  - Helm values for the gateway;
  - a file path for the CLI.
- **Audit:** events (scrubbed, reviewed, sent, restored, blocked, with counts and policy hash) go to the firm's own
  sink: JSON lines, syslog or OpenTelemetry.
- **Gateway:** OpenAI- and Anthropic-compatible endpoints, per-team policy, SSO (OIDC) for its admin page, and rate
  and destination limits.
- **Supply chain:**
  - signed releases;
  - an SBOM with each release;
  - model weights pinned by SHA-256;
  - no runtime dependency fetched from the network;
  - reproducible bundles.
- **Bring your own eval:** `agent-obf eval` scores the firm's own labelled documents on their own machine, with the
  same leak-rate report, so a firm measures it on its documents rather than trusting our benchmark.

## 7. Modes beyond the chat box

Each mode reuses the pipeline; only the input or the output changes.

1. **Agent guard:** an MCP server and a Claude Code hook, so coding and research agents read client files already
   scrubbed. The daemon keeps one key per session.
2. **Surrogates:** consistent fake values instead of placeholders, for better model prose, demos and test fixtures.
3. **Table mode:** for microdata (survey responses, payroll, claims).
   - Direct identifiers go.
   - Quasi-identifiers are coarsened (ages to bands, ZIP codes to three digits, rare job titles merged) until every
     row shares its quasi-identifiers with at least k − 1 others.
   - It reports the k reached and the cells it changed.
4. **Fine-tuning corpus:** batch-scrub a folder into JSONL with surrogates, with cross-file entity resolution, so a
   firm can tune a local model on its own work.
5. **Permanent redaction:** PDFs with the text removed (not only covered) and no key.
6. **Meeting transcripts:** local Whisper speech-to-text, then the same scrub, with speaker names as entities.
7. **Logs and agent transcripts:** scrub before they leave for a logging or monitoring service; a streaming mode with
   a fixed key per stream.
8. **Repository scanner:** a pre-commit hook and CI step that reports personal data in code, fixtures and test data,
   with SARIF output.

## 8. Evaluation (M0, built)

- **`eval/fetch.py`:** builds frozen dev and holdout splits from Nemotron-PII, Gretel synthetic finance, TAB and Tonic
  PrivacyBench, at pinned revisions. `eval/splits.json` holds each file's hash.
- **`eval/run.js`:**
  - Metrics:
    - **leak rate:** the share of documents that still hold a direct identifier, with Wilson 95% intervals;
    - **share of direct identifiers removed;**
    - **wrong text cut:** ordinary text replaced by mistake;
    - **split and merged:** placeholder counts for entity resolution.
  - **The holdout** needs a reason, refuses to print misses, and logs every run.
  - **`--check`** fails CI when the rules get worse than `eval/baseline-dev.json`.

v1 on the holdout (rules only):

| Set | Leak rate | Direct removed |
|---|---|---|
| Nemotron-PII forms and records | 13.2% | 96.2% |
| Gretel finance | 23.0% | 88.6% |
| PrivacyBench email and Slack (human labels) | 51.7% | 51.2% |
| PrivacyBench document pages (human labels) | 73.2% | 83.5% |
| TAB court cases | 100% | 61.9% |

The rules hold up on forms and fail on conversation, long documents and anything without a label beside it. That
gap is what the model detectors and entity resolution are for.

Still to build in the evaluation:

- **Placeholder survival:** send scrubbed documents to real models with real tasks, and measure how many
  placeholders come back intact and how many restore correctly.
- **Latency** per surface on a reference laptop.
- **A table-mode benchmark:** k reached against cells changed.
- **The release gate:** a release must beat the previous release's holdout leak rate on every set, with the 95%
  intervals not overlapping where the claim is "better", and it must not increase `merged`.

## 9. Threat model (short)

| Way out | Control |
|---|---|
| The model provider | the scrub, review and leak gate; policy can block |
| The tool's own network | no network in the engine; the extension's CSP allows only Hugging Face (the model download) and the feedback address, the add-in's only Microsoft's office.js and the feedback address; the gateway allows only configured upstreams |
| The key | encrypted at rest, local, expiring, never in a document |
| Audit and logs | no values, only counts, types and hashes of the policy |
| Model weights or a dependency swapped | SHA-256 pinning, lockfiles, SBOM, signed releases |
| Prompt injection in the document asking the model to reveal placeholders | the model never had the values; restore only fills ids that are in the key |
| What facts give away | not solved; reported in the audit view as context details, and stated in the docs |

## 10. Milestones

| | What | Status (2026-11-25) |
|---|---|---|
| M0 | Evaluation: frozen splits, leak rate with Wilson intervals, entity split and merge scoring, baseline check | done; plus a placeholder-survival check against a local model (`eval/survival.js`) |
| M1 | Stages, worker pool, fuse with evidence | the model detectors run in worker threads, and a daemon keeps them loaded between runs. The TypeScript port is dropped: Node runs this JavaScript as it is, and a port changes nothing a user sees. `tsc --checkJs` can add type checking if contributors want it |
| M2 | Model detectors, entity resolution | done for privacy-filter and GLiNER-PII (base), with the holdout run (README). GLiNER's score cut-off (0.3) chosen on dev, then checked on the holdout |
| M3 | Review UI, daemon, MCP server, agent hook | done |
| M4 | Browser extension and Word add-in | Chrome/Edge and Firefox builds, with GLiNER-PII in the browser as an opt-in download; Word add-in with HTTPS serving for sideloading. Tested in Chromium and against an office.js stand-in; real Word, automated Firefox and store submissions are open |
| M5 | Gateway, Helm chart | done, with the review policy: held requests, a review page behind an OIDC proxy or a token, and decisions that grow the firm's word list |
| M6 | Modes | done: surrogates, redaction (text, Word, PDF), streaming, folders, table k-anonymity, the repository scanner, transcripts and local speech-to-text |
| M7 | Releases | a tag-triggered workflow: npm trusted publishing with provenance, attested release files and gateway image. Not run yet: the repository is not public |

Still to do before a firm relies on it:

- Run the Word add-in in real Word and the Firefox build in Firefox; submit to the stores.
- Get an independent security review and pen test of the gateway, the extension and the add-in.
- Publish the first release from the workflow.
