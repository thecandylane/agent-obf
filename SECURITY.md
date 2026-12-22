# Security

agent-obf handles the most sensitive text a firm has, so a flaw in it matters. Report one privately through this
repository's **Security** tab ("Report a vulnerability"). Please do not open a public issue.

We aim to acknowledge a report within three working days, and to tell you what we found and when a fix ships.

## What counts

- A value that a scrub found but that still reaches the output: in the scrubbed text, the edited Word copy, a
  gateway request, an extension paste or an audit record.
- A key (the placeholder-to-value map) written somewhere it should not be: a document, a log, a message to a page
  or another tab, or a file other users can read.
- Any network request other than the ones the documentation names: the model API through the gateway, Microsoft's
  office.js, an Ollama address you give, model files from Hugging Face when you download a model, and feedback you
  choose to send (to schliewesystems.com, or your firm's own address).
- Something that changes the pinned models or dependencies without the hash checks noticing.
- A way for a web page, a document or a model's answer to make the tool do something it should not (prompt
  injection that reaches restore, a crafted .docx, a malicious zip).

A value the detectors miss (a name with no clue around it, say) is an accuracy problem, not a vulnerability. Please
report it as an issue, without the real value. `eval/` measures misses, and nothing claims to find everything.

## How it is built to fail

- The leak gate searches the output again for every value found, and replaces what survived.
- The gateway refuses to send a request that still holds a replaced value.
- The Word copy is read back and refused if a value survived.
- A detector that fails stops the scrub rather than letting text through less checked.
- The design and the threat model are in `docs/design.md`, and what each platform allows is in `docs/surfaces.md`.

## Checking a release

Every release is built by `.github/workflows/release.yml` from a version tag, and nothing is built by hand.

- **The npm package** is published with npm's trusted publishing, so it carries a provenance statement linking it
  to the commit and workflow that built it. Check it with `npm audit signatures`.
- **The release files** (the review page, both extensions, the Word add-in, the SBOM) carry signed build-provenance
  attestations. Check one with `gh attestation verify <file> --repo thecandylane/agent-obf`.
- **The gateway image** carries the same attestation. Check it with
  `gh attestation verify oci://ghcr.io/thecandylane/agent-obf-gateway:<version> --repo thecandylane/agent-obf`.
