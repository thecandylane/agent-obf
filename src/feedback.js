// Feedback to the maker: a note the person writes, scrubbed by agent-obf itself before it leaves, plus diagnostics
// they can see and turn off. Nothing is sent on its own: every report is shown in full and sent by the person.
// Diagnostics are versions, settings and counts, never text they pasted or values agent-obf found.
// A firm can turn it off (the extension's managed `feedback: false`) or send it to its own address (FEEDBACK_URL
// at build time, AGENT_OBF_FEEDBACK_URL for the CLI).
export const FEEDBACK_URL = 'https://schliewesystems.com/api/agent-obf/feedback';
export const KINDS = ['bug', 'missed', 'wrong', 'idea', 'other']; // missed: a value was not hidden; wrong: one was hidden that should not be
const SURFACES = ['cli', 'extension', 'word', 'gateway', 'mcp', 'web'];

/** The report exactly as it will be sent. `scrubText` hides names and numbers in the note (and the contact stays as typed: they chose to give it). */
export function feedbackReport({ surface, version, kind, message, diag = null, contact = '' }, scrubText) {
  if (!SURFACES.includes(surface)) throw new Error(`unknown surface ${surface}`);
  if (!KINDS.includes(kind)) throw new Error(`kind is one of ${KINDS.join(', ')}`);
  const note = String(message ?? '').trim();
  if (!note) throw new Error('write a note first');
  if (note.length > 4000) throw new Error('keep the note under 4,000 characters');
  const flat = diag && Object.fromEntries(Object.entries(diag).filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v)).map(([k, v]) => [k.slice(0, 40), typeof v === 'string' ? v.slice(0, 120) : v]).slice(0, 30));
  return { v: 1, surface, version: String(version).slice(0, 20), kind, message: scrubText(note), ...(flat ? { diag: flat } : {}), ...(contact.trim() ? { contact: contact.trim().slice(0, 200) } : {}) };
}

/**
 * The Firefox data-collection consent a report needs (scripts/build-extension.mjs declares both optional): a note and
 * its diagnostics are technical and interaction data; an email for a reply is personally identifying.
 */
export const consentFor = (report) => ['technicalAndInteraction', ...(report.contact?.trim() ? ['personallyIdentifyingInfo'] : [])];

export async function sendFeedback(report, url = FEEDBACK_URL) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(report) });
  if (!res.ok) throw new Error(`feedback was not accepted (${res.status}): ${(await res.text()).slice(0, 200)}`);
  return true;
}
