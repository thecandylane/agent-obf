// A second pair of eyes from a local model: Ollama on this machine (or one you host and trust) lists the identifying
// strings the rules can't know about (a surname alone, a client's code name, a name from outside the US lists). The
// model only adds: what it returns is matched back into the text by the engine, so a made-up string changes nothing,
// and the rules still run whatever the model says. Nothing here is sent anywhere but the Ollama URL you give.

const SYSTEM = `You find confidential and personal information in documents so it can be removed before the document is shared.
List every exact substring of the document that could identify a person, an organization, a client or a place, or that is confidential:
full and partial names of people (first names, surnames, nicknames, initials with a surname), company, client, firm, agency and
product or project names, street addresses, cities and counties, emails, phone numbers, usernames, account, customer, employee,
policy, case and ID numbers, dates of birth, passwords and keys.
Copy each one exactly as it is written in the document. Do not list ordinary words, job titles, generic amounts or the document's topic.`;

const SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: { text: { type: 'string' }, type: { type: 'string', enum: ['PERSON', 'ORG', 'LOCATION', 'ID', 'CONTACT', 'SECRET', 'PRIVATE'] } },
        required: ['text', 'type'],
      },
    },
  },
  required: ['items'],
};

/** The text cut into pieces of about `size` characters, at paragraph or line ends where it can be. */
export function chunks(text, size = 2500) {
  const out = [];
  let at = 0;
  while (at < text.length) {
    let end = Math.min(text.length, at + size);
    if (end < text.length) {
      const cut = Math.max(text.lastIndexOf('\n\n', end), text.lastIndexOf('\n', end));
      if (cut > at + size / 2) end = cut;
    }
    out.push(text.slice(at, end));
    at = end;
  }
  return out;
}

/** A reply's body as text, read up to max bytes: an endpoint that sends more is cut off, not buffered. */
async function capped(res, max) {
  if (!res.body) return '';
  const reader = res.body.getReader(), parts = [];
  for (let n = 0; ;) {
    const { value, done } = await reader.read();
    if (done) break;
    if ((n += value.length) > max) { reader.cancel().catch(() => {}); throw new Error(`the local model's reply passed ${max} bytes`); }
    parts.push(value);
  }
  return new Blob(parts).text();
}

/**
 * The model's findings for a text: [{ text, type }], with `.skipped`, the number of pieces the model failed on (it
 * loops or errors now and then; such a piece is tried once more, warmer, then left to the rules). Options: model
 * (default qwen3:8b), url (default http://127.0.0.1:11434), fetch (for tests), signal, timeout (ms a piece may take,
 * default 120 s; a piece that runs out is left to the rules, not retried) and maxBytes (the largest reply read,
 * default 1 MB; a legitimate one is a few KB).
 */
export async function findWithModel(text, { model = 'qwen3:8b', url = 'http://127.0.0.1:11434', fetch: f = globalThis.fetch, signal, timeout = 120_000, maxBytes = 1 << 20 } = {}) {
  const found = [];
  found.skipped = 0;
  const ask = async (part, temperature) => {
    const res = await f(`${url.replace(/\/$/, '')}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // a redirect would re-send the document to a host nobody named
      redirect: 'error',
      signal: AbortSignal.any([AbortSignal.timeout(timeout), ...(signal ? [signal] : [])]),
      body: JSON.stringify({
        model,
        stream: false,
        think: false,
        format: SCHEMA,
        // a cap and a repeat penalty: with a schema, a small model can otherwise list the same item until Ollama stops it
        options: { temperature, num_ctx: 8192, num_predict: 1536, repeat_penalty: 1.15 },
        messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: `Document:\n"""\n${part}\n"""` }],
      }),
    });
    const body = await capped(res, maxBytes);
    if (!res.ok) {
      const e = new Error(`the local model answered ${res.status}: ${body.slice(0, 200)}`);
      e.retry = res.status >= 500;
      throw e;
    }
    const parsed = JSON.parse(JSON.parse(body).message?.content || '{}');
    return Array.isArray(parsed?.items) ? parsed.items : [];
  };
  for (const part of chunks(text)) {
    let items = null;
    for (const temperature of [0, 0.4]) {
      try {
        items = await ask(part, temperature);
        break;
      } catch (e) {
        // no Ollama there, a wrong URL, CORS, a 4xx (no such model): say so rather than skip quietly
        if (e.name === 'AbortError' || e.name === 'TypeError' || e.retry === false) throw e;
        if (e.name === 'TimeoutError') break; // a second try would wait as long again
      }
    }
    if (!items) { found.skipped++; continue; }
    const seen = new Set();
    for (const it of items) {
      const t = typeof it?.text === 'string' ? it.text.trim() : '';
      if (t.length < 2 || seen.has(t)) continue;
      seen.add(t);
      found.push({ text: t, type: it.type === 'CONTACT' || it.type === 'ID' ? 'PRIVATE' : it.type });
    }
  }
  return found;
}
