// Recall on labelled PII benchmarks: for every labelled span, did the scrubbed text keep any of it?
// node eval/run.js [file.jsonl ...] [--model qwen3:8b] [--limit n] [--misses label] [--all-categories]
// Data: eval/fetch.sh writes eval/data/*.jsonl (Nemotron-PII, CC-BY-4.0; Gretel synthetic PII finance, Apache-2.0).
import { readFileSync } from 'node:fs';
import { scrub, CATEGORIES } from '../src/node.js';
import { findWithModel } from '../src/llm.js';

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); return i === -1 ? dflt : args.splice(i, 2)[1]; };
const flag = (name) => { const i = args.indexOf(name); if (i !== -1) args.splice(i, 1); return i !== -1; };
const model = opt('--model');
const limit = +opt('--limit', 1e9);
const showMisses = opt('--misses');
const allOn = flag('--all-categories');
const files = args.length ? args : ['eval/data/nemotron_us_600.jsonl', 'eval/data/gretel_fin_en_300.jsonl'];

// Labels that identify someone or something on their own; the rest are context (quasi-identifiers)
const DIRECT = new Set(`first_name last_name name company_name company email phone_number fax_number street_address ssn credit_debit_card
  credit_card_number account_number bank_routing_number swift_bic swift_bic_code iban bban customer_id employee_id medical_record_number
  health_plan_beneficiary_number date_of_birth passport_number driver_license_number certificate_license_number tax_id user_name url
  ipv4 ipv6 mac_address api_key password pin account_pin cvv credit_card_security_code http_cookie license_plate vehicle_identifier
  device_identifier unique_id biometric_identifier coordinate local_latlng postcode`.split(/\s+/));

const categories = allOn ? Object.fromEntries(Object.keys(CATEGORIES).map((k) => [k, true])) : undefined;
const stats = {}; // label → { n, caught, partial, missed }
const misses = [];
let docs = 0, cleanDocs = 0, gateHits = 0, ms = 0, plain = 0, plainCut = 0, skipped = 0;
const gateSamples = [];

for (const file of files) {
  const rows = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).slice(0, limit);
  for (const row of rows) {
    const t0 = performance.now();
    const found = model ? await findWithModel(row.text, { model }) : [];
    skipped += found.skipped ?? 0;
    const r = scrub(row.text, { categories, found });
    ms += performance.now() - t0;
    docs++;
    gateHits += r.gate.length;
    const covered = new Uint8Array(row.text.length);
    for (const s of r.spans) covered.fill(1, s.start, s.end);
    const outKey = r.text.toLowerCase().replace(/\[[A-Z_]+_\d+\]/g, ' ');
    let leakedDirect = false;
    // over-replacement: letters and digits outside every labelled span that were replaced anyway
    const gold = new Uint8Array(row.text.length);
    for (const g of row.spans) gold.fill(1, g.start, g.end);
    for (let k = 0; k < row.text.length; k++) if (!gold[k] && /[\p{L}\p{N}]/u.test(row.text[k])) { plain++; plainCut += covered[k]; }
    if (flag('--gate') || gateSamples.length < 0) {}
    for (const h of r.gate) if (gateSamples.length < 40) gateSamples.push(`${h.type}: ${JSON.stringify(h.text)}`);
    for (const g of row.spans) {
      const st = (stats[g.label] ??= { n: 0, caught: 0, partial: 0, missed: 0 });
      st.n++;
      let alnum = 0, hit = 0;
      for (let k = g.start; k < g.end; k++) if (/[\p{L}\p{N}]/u.test(row.text[k])) { alnum++; hit += covered[k]; }
      const value = row.text.slice(g.start, g.end);
      // the gate works on the output, so a value it removed is caught even if no input span covered it
      const stillThere = outKey.includes(value.toLowerCase());
      if (alnum === 0 || hit === alnum || !stillThere) st.caught++;
      else if (hit > 0) st.partial++;
      else st.missed++;
      if (hit < alnum && stillThere) {
        if (DIRECT.has(g.label)) leakedDirect = true;
        if (showMisses && (showMisses === 'all' || showMisses === g.label)) misses.push(`${g.label}: ${JSON.stringify(value)}  …${JSON.stringify(row.text.slice(Math.max(0, g.start - 40), g.end + 40))}`);
      }
    }
    if (!leakedDirect) cleanDocs++;
  }
}

const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) : '-').padStart(6);
const rows = Object.entries(stats).sort((a, b) => b[1].n - a[1].n);
const sum = (pred) => rows.filter(([l]) => pred(l)).reduce((acc, [, s]) => ({ n: acc.n + s.n, caught: acc.caught + s.caught }), { n: 0, caught: 0 });
const d = sum((l) => DIRECT.has(l));
const q = sum((l) => !DIRECT.has(l));
console.log(`docs ${docs} · ${model ? `rules + ${model}` : 'rules only'}${allOn ? ' · every category on' : ''} · ${(ms / docs).toFixed(1)} ms/doc · gate caught ${gateHits}${model ? ` · model skipped ${skipped} piece(s)` : ''}`);
console.log(`direct identifiers: ${pct(d.caught, d.n)}% of ${d.n} spans fully removed · documents with no direct identifier left: ${pct(cleanDocs, docs)}%`);
console.log(`context details:    ${pct(q.caught, q.n)}% of ${q.n} spans removed`);
console.log(`ordinary text:      ${pct(plainCut, plain)}% of letters and digits outside every labelled span were replaced too (lower is better)`);
if (process.env.GATE) console.log(gateSamples.join('\n'));
console.log('\nlabel                              n   caught  partial  missed');
for (const [l, s] of rows) console.log(`${(DIRECT.has(l) ? '' : '~') + l}`.padEnd(32) + String(s.n).padStart(5) + pct(s.caught, s.n) + '%' + pct(s.partial, s.n) + '%' + pct(s.missed, s.n) + '%');
if (misses.length) console.log('\n' + misses.slice(0, 60).join('\n'));
