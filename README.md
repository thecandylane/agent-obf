# agent-obf

Take the names, account numbers, addresses and client names out of a document before an AI model reads it, and put
them back in the answer. The model works on `[PERSON_1]` and `[ORG_2]`; the key that links them stays on your machine.

```text
To: John Smith, CFO, Egret Energy Partners LLC            To: [PERSON_1], CFO, [ORG_1]
John, wire the retainer to routing 065000090,       →     [PERSON_1], wire the retainer to routing [ROUTING_1],
acct 1234567890. Smith asked whether TCG can              acct [ACCOUNT_1]. [PERSON_1] asked whether [ORG_2] can
model Egret's Q3 revenue ($4.2M, up 3.1%).                model [ORG_1] Q3 revenue ($4.2M, up 3.1%).
```

It runs in Node or a browser with no dependencies and no network. The one exception is optional: it can ask a local
model (Ollama) you point it at, on your own machine or one you host, to find names the rules can't know.

## Use it

```sh
agent-obf scrub memo.docx --out memo.txt        # writes memo.txt and memo.docx.key.json (mode 600)
# send memo.txt to Claude, ChatGPT or anyone; save the answer as answer.txt
agent-obf restore answer.txt --key memo.docx.key.json
agent-obf check memo.docx                       # list what would be replaced; writes nothing
```

- **Files:** .txt, .md, .csv, .json, .eml and .html; .docx, .xlsx and .pptx, including their author, company,
  comments, tracked deletions, headers, footers, notes and link targets; .pdf through `pdftotext` (poppler).
- **Your words:** `--terms words.txt` (default `~/.config/agent-obf/terms.txt`), one a line, e.g. `Teche Consulting = ORG`.
  They are found in every spelling: any case, possessive, plural, hyphenated, inside identifiers, glued into a domain.
- **A local model:** `--model qwen3:8b` asks Ollama at `--ollama` (default `http://127.0.0.1:11434`).
- **Categories:** `--on dates`, `--off ids` and so on; `agent-obf --help` lists them. Dates and ages are off by
  default, because the analysis usually needs them.
- **In a browser:** [schliewesystems.com/obfuscate](https://schliewesystems.com/obfuscate) runs the same engine
  under a security policy that blocks every request except one to your own Ollama.

As a library:

```js
import { scrub, restore } from 'agent-obf/node'; // in a browser: 'agent-obf' after setNameLists(names.json)
const r = scrub(text, { terms: 'Egret = ORG' });
r.text;      // the scrubbed text
r.key;       // { map: { PERSON_1: 'John Smith', ... } }: keep it private
restore(answer, r.key);
```

## How it decides

1. **Shapes:** emails, phones, SSNs and tax IDs, card numbers (checksum or card-shaped), IBANs (mod-97), routing
   numbers (ABA checksum), IP and MAC addresses, street addresses, and credentials, using ref-radar's secret rules.
2. **Labels:** anything after a label that says what it is: `Name:`, `**Client:**`, `| DOB | … |`, a table or CSV
   column headed `Customer ID`, a JSON key, an XML tag, or a sentence like "the PIN is 4421".
3. **Names:** titles, US first names and surnames (SSA and Census public data), greetings and sign-offs,
   `LAST, FIRST`, organization suffixes (Inc, LLC, Group, Partners…), and usernames built from names.
4. **Mentions:** once "Maria Thibodeaux" is found, "Maria", "Maria's" and "Thibodeaux" are the same `[PERSON_1]`.
   An email's name and domain and an acronym in parentheses are found again elsewhere.
5. **Folding:** every match runs on a folded copy of the text, so look-alike Cyrillic or Greek letters, full-width
   and foreign digits, odd dashes and invisible characters hide nothing. This is ported from ref-radar.
6. **The leak gate:** after replacing, every value, name part and number is looked for again in the result through
   the same folding, and replaced if it survived.

## What it catches, measured

`eval/run.js` scores it on 900 labelled documents: 600 US documents from NVIDIA's Nemotron-PII (CC-BY-4.0) and 300
English financial documents from Gretel's synthetic PII finance set (Apache-2.0). They are forms, letters, tables,
emails, JSON, XML and SWIFT messages. `uv run --with pyarrow --with pandas python eval/fetch.py` downloads them.
The ai4privacy sets are not used: their license is non-commercial.

| Rules only, 900 documents | |
|---|---|
| Direct identifiers fully removed (names, companies, contact details, account/card/ID numbers, addresses, credentials) | 93.3% of 4,519 |
| Documents with no direct identifier left | 84.0% |
| Context details removed (city, occupation, age, dates…), most of which are off by default | 11.0% of 1,957 |
| Ordinary text replaced by mistake | 5.1% |
| Time | about 3 ms a document |

The full table, label by label, is in `eval/rules-900.txt`. The rules miss names with no clue around them: a surname
alone, a company name without Inc or LLC, a name outside the US lists. Your word list fixes that for the names you
know, and a local model finds more. On the first 120 of the documents, adding qwen3:8b on a MacBook:

| 120 documents | Rules only | Rules + qwen3:8b |
|---|---|---|
| Direct identifiers fully removed | 91.4% | 94.3% |
| Documents with no direct identifier left | 79.2% | 85.0% |
| Context details removed | 12.6% | 39.3% |
| Ordinary text replaced by mistake | 5.2% | 8.9% |
| Time a document | 3.5 ms | 4.5 s |

(`eval/rules-120.txt`, `eval/model-qwen3-8b-120.txt`; the rules have improved since those two runs.)

**Nothing finds everything.** Read the result before you send it. Facts can identify someone without a name ("the
only cardiologist in Opelousas"), and no tool removes that.

## Test

```sh
npm test          # the engine, documents and model client, including look-alike and invisible-character tricks
node eval/run.js  # the benchmark; --model qwen3:8b to add a local model, --misses <label> to see what it missed
```

## License

MIT. The name lists in `data/names.json` come from the Social Security Administration's baby-name counts and the
Census Bureau's 2000 surname list, both public domain. The benchmark documents are not in this repo; `eval/fetch.py`
downloads them under their own licenses (CC-BY-4.0 and Apache-2.0). The firms and people in the tests and examples are
made up.
