// Scoring for eval/run.js, kept apart so test/score.test.js can check it.
// A row is {id, text, spans: [{start, end, label, tier: 'direct'|'quasi'|'keep', entity}]};
// a result is what scrub() returns: {text, spans: [{start, end, id}]}.

const ALNUM = /[\p{L}\p{N}]/u;

/** Wilson score interval for k successes in n trials, as fractions. */
export function wilson(k, n, z = 1.96) {
  if (!n) return [0, 1];
  const p = k / n, z2 = z * z, d = 1 + z2 / n;
  const mid = (p + z2 / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / d;
  return [Math.max(0, mid - half), Math.min(1, mid + half)];
}

// Words that point to nobody when they are all that is left of a value: "Mr [PERSON_1]", "[PERSON_1] and [PERSON_2]"
const FILLER = /^(?:mr|mrs|ms|miss|dr|and|or|of|the|a|at|for|in|on|to|by|v|vs)$/i;

/**
 * Scores one document.
 * A labelled span counts as removed when every word of it was inside a replaced span, but for FILLER, or when none of
 * it was and its value no longer appears in the output (the leak gate works on the output, so it can remove a value no
 * input span covered). A leak is `whole` when the value can still be read in full, and otherwise a part of it is left:
 * the suite of a hidden street, "Insights" after a hidden "SocioSpark". Until 2026-12-23 those parts were not counted.
 */
export function scoreDoc(row, r) {
  const covered = new Uint8Array(row.text.length);
  for (const s of r.spans) covered.fill(1, s.start, s.end);
  const masked = new Uint8Array(row.text.length); // labelled direct or quasi: replacing it is not a mistake
  for (const g of row.spans) if (g.tier !== 'keep') masked.fill(1, g.start, g.end);
  const out = r.text.toLowerCase().replace(/\[[A-Z_]+_\d+\]/g, ' ');

  const doc = { direct: 0, directRemoved: 0, quasi: 0, quasiRemoved: 0, plain: 0, plainCut: 0, leaks: [], links: [], labels: {} };
  for (let k = 0; k < row.text.length; k++) if (!masked[k] && ALNUM.test(row.text[k])) { doc.plain++; doc.plainCut += covered[k]; }
  for (const g of row.spans) {
    if (g.tier === 'keep') continue;
    let alnum = 0, hit = 0;
    for (let k = g.start; k < g.end; k++) if (ALNUM.test(row.text[k])) { alnum++; hit += covered[k]; }
    const value = row.text.slice(g.start, g.end);
    const gone = !out.includes(value.toLowerCase());
    const removed = alnum === 0 || hit === alnum || (gone && (hit === 0 || !left(row.text, g, covered)));
    const st = (doc.labels[g.label] ??= { tier: g.tier, n: 0, removed: 0, partial: 0 });
    st.n++;
    if (removed) st.removed++;
    else if (hit) st.partial++;
    if (g.tier === 'direct') {
      doc.direct++;
      if (removed) doc.directRemoved++;
      else doc.leaks.push({ label: g.label, value, at: g.start, whole: !gone });
    } else {
      doc.quasi++;
      if (removed) doc.quasiRemoved++;
    }
    // which placeholder(s) this entity's mention became; ids are per document, so they are scoped by row
    if (g.tier === 'direct' && g.entity != null) {
      for (const s of r.spans) if (s.start < g.end && s.end > g.start && s.id) doc.links.push({ entity: `${row.id}#${g.entity}`, id: `${row.id}#${s.id}` });
    }
  }
  return doc;
}

/** Is a word of the span, or a part of one, still to be read? */
function left(text, g, covered) {
  for (const m of text.slice(g.start, g.end).matchAll(/[\p{L}\p{N}]+/gu)) {
    const a = g.start + m.index;
    if (!covered.subarray(a, a + m[0].length).every(Boolean) && !FILLER.test(m[0])) return true;
  }
  return false;
}

/** The result a tool's finds give, as scrub() would report them: [[start, end, kind]] in any order, overlaps joined. */
export function mask(text, finds) {
  const spans = [];
  for (const [start, end] of finds.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0])) {
    const last = spans.at(-1);
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else spans.push({ start, end });
  }
  let out = '', at = 0;
  for (const s of spans) { out += text.slice(at, s.start) + '[HIDDEN_1]'; at = s.end; }
  return { text: out + text.slice(at), spans };
}

/**
 * Entity resolution, from the links of many documents.
 * split:  one entity given two placeholders of the same type (Maria Thibodeaux is PERSON_1 here and PERSON_3 there)
 * merged: one placeholder given to two entities; restore then puts the wrong name back in the answer
 */
export function consistency(links) {
  const byEntity = new Map(), byId = new Map();
  for (const { entity, id } of links) {
    const type = id.slice(id.lastIndexOf('#') + 1).replace(/_\d+$/, '');
    const k = `${entity}|${type}`;
    if (!byEntity.has(k)) byEntity.set(k, new Set());
    byEntity.get(k).add(id);
    if (!byId.has(id)) byId.set(id, new Set());
    byId.get(id).add(entity);
  }
  let split = 0, merged = 0;
  for (const ids of byEntity.values()) if (ids.size > 1) split++;
  for (const ents of byId.values()) if (ents.size > 1) merged++;
  return { entities: byEntity.size, split, ids: byId.size, merged };
}

/** Totals for a list of scored documents. */
export function summarize(docs) {
  const t = { docs: docs.length, leakedDocs: 0, wholeDocs: 0, direct: 0, directRemoved: 0, quasi: 0, quasiRemoved: 0, plain: 0, plainCut: 0, labels: {}, links: [] };
  for (const d of docs) {
    if (d.leaks.length) t.leakedDocs++;
    if (d.leaks.some((l) => l.whole)) t.wholeDocs++;
    for (const k of ['direct', 'directRemoved', 'quasi', 'quasiRemoved', 'plain', 'plainCut']) t[k] += d[k];
    for (const [l, s] of Object.entries(d.labels)) {
      const a = (t.labels[l] ??= { tier: s.tier, n: 0, removed: 0, partial: 0 });
      a.n += s.n; a.removed += s.removed; a.partial += s.partial;
    }
    t.links.push(...d.links);
  }
  const { links, ...rest } = t;
  return { ...rest, consistency: consistency(links) };
}

// A department any firm may have (Legal, the HR team, Finance & Accounting): it points to nobody, and an answer about the
// document needs it, so the report also gives the leak rate without these. The words were fixed on 2026-12-22, before the
// holdout run that first used them, and only words found in every industry are in: "Artist Relations", "737 Supply
// Chain" and "Fabric Care" still count as leaks.
const DEPARTMENT = new Set(`legal regulatory counsel compliance finance financial accounting accounts payable receivable treasury tax audit risk
  hr human resources people talent recruiting payroll benefits operations ops it technology engineering security facilities
  sales marketing communications pr public investor customer client support service services success product design data
  analytics research development r d strategy procurement purchasing supply chain logistics quality safety training
  administration admin executive leadership management board committee corporate business planning internal external
  team teams department dept group office function unit desk`.split(/\s+/));
export const isDepartment = (value) => {
  const ws = value.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !/^(?:the|and|of|for|our|s)$/.test(w));
  return ws.length > 0 && ws.every((w) => DEPARTMENT.has(w));
};
