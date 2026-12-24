// People and organizations by rule: honorifics, known first names and surnames (US public data, data/names.json, and
// Wikidata's given names, name-words.js), names in lower case, nicknames, label lines ("Prepared by:", "Client:"),
// greetings and sign-offs, LAST, FIRST, and organization suffixes and the words company names end in. Rules
// miss names they have no clue for (a surname alone, a name from outside the lists); the user's own word list and a
// local model (llm.js) close that gap, and every rule leans toward replacing too much rather than too little.

import { CORE_WORDS, COMMON_WORDS } from './common-words.js';
import { NAME_WORDS, MORE_FIRST, ORG_ENDS } from './name-words.js';
import { COMPANIES } from './companies.js';

let LISTS = null;
/** Give the name lists: { first: [...], last: [...] } (data/names.json). Node loads them itself; a browser passes them in. */
export function setNameLists(data) {
  LISTS = { first: new Set([...data.first, ...MORE_FIRST.split(' ')]), last: new Set(data.last) };
}

const words = (s) => new Set(s.split(/\s+/).filter(Boolean));
const HONORIFIC = words('mr mrs ms miss mx dr prof professor rev reverend fr father sr sister hon judge justice sen senator rep representative gov governor mayor capt captain lt sgt officer det detective atty attorney coach chief president ceo cfo coo cto director');
const TITLE_ABBREV = /^(?:mr|mrs|ms|mx|dr|prof|rev|fr|sr|hon|sen|rep|gov|capt|lt|sgt|det|atty)$/;
// First names that are also everyday words, months, days or places: never a person on their own
const AMBIGUOUS = words(`will may june april august march mark bill grant rose hope faith joy dawn art max gene ray frank sue pat sandy rich
  guy earl lane chase page summer autumn winter sky royal king prince princess major general miles hunter price young ivory amber ruby
  pearl crystal iris violet holly ivy daisy lily poppy penny bud buck carol christian constance patience prudence trinity destiny harmony
  melody unique precious justice liberty freedom honor sterling rock stone wood woods ford bay bishop pope deacon hall baker carter cooper
  mason taylor parker porter tanner walker archer fisher fletcher gardner marshall dean cash chance forest river brook brooks glenn dale
  heath reed rush wade wiley paris london austin dallas houston jackson madison lincoln charlotte phoenix denver florence savannah
  augusta columbia raleigh orlando tyler victoria sydney cleveland chester camden georgia virginia carolina dakota montana nevada indiana
  jordan china india israel kenya chad sudan america asia britain else even long love lovely new north south east west sunday monday
  tuesday wednesday thursday friday saturday january february september october november december christmas easter god lord jesus
  allah buddha mercy grace golden silver green brown white black gray grey red blue gold rich early late best happy merry star
  sunny stormy windy rain snow storm lucky bliss bless blessing eden zion heaven angel angels saint ace an the in on of to dear
  sir madam lady gentleman sterling noble so said see do don ben al ed jo bo alia nan`);
// Names that are also ordinary English words (SCOWL): in lower case they are words
const WORDISH = words(NAME_WORDS);
const PLACE_WORD = words('city county parish township borough beach springs heights falls island islands harbor harbour valley hills creek village junction station');
const PLACE_ABBREV = /^(?:st|mt|ft|ste|bros)$/; // St. Louis, Mt. Hood, Warner Bros. Discovery
const ORG_ABBREV = /^(?:inc|co|corp|ltd|llc|llp|lp|plc|pc|pa|intl|assn|mfg)$/; // joins only another suffix: Co. Ltd
const ORG_SUFFIX = words(`inc incorporated llc l.l.c lp llp lllp pllc pc p.c pa ltd limited corp corporation co company companies group
  partners partnership associates holdings consulting consultants advisors advisory capital ventures bank bancorp credit union trust
  fund funds foundation institute university college school academy hospital clinic health healthcare medical agency department dept
  authority commission council board bureau office services solutions technologies technology systems labs laboratories studios
  industries enterprises international global gmbh ag sa plc nv bv oy ab as srl spa kk realty properties insurance assurance mutual
  financial securities investments management media communications networks energy logistics manufacturing pharmaceuticals
  therapeutics biosciences analytics society association federation union church ministries shipyard shipyards offshore
  marine construction contractors builders fabrication engineering transport transportation trucking freight farms
  ${ORG_ENDS}`);
const PRODUCTS = words(`javascript typescript powerpoint onedrive sharepoint linkedin youtube github gitlab paypal wordpress
  quickbooks fedex docusign hubspot mailchimp whatsapp facetime phd macos playstation openai chatgpt deepseek`);
const CONNECT = words('& and of the for de du la le von van der den da di y');
const JOB = /^(?:officer|analyst|manager|director|engineer|specialist|coordinator|administrator|assistant|associate|representative|supervisor|technician|architect|counsel)s?$/;
// Capitalized words that start a place or a phrase, never a person's first word
const NOT_FIRST = words(`one two three four five six seven eight nine ten twenty thirty forty fifty sixty seventy eighty ninety hundred new san los las north south east west united saint st fort port lake mount mt great the a an in on of for to dear hi hello
  from by with at as if or and but our your my his her their this that these those all any each every no not please thank thanks
  january february march april may june july august september october november december monday tuesday wednesday thursday friday
  saturday sunday section table figure exhibit appendix chapter article schedule part item note page total annual quarterly
  federal state national county city district court street avenue road us usa contact call email phone fax ask ask about see meet
  send reply forward attach attached regarding re fw fwd subject cc bcc`);
const LABEL = String.raw`(?:name|full name|legal name|from|to|cc|bcc|attn|attention|contact|signed|signature|prepared by|prepared for|reviewed by|approved by|submitted by|written by|author|owner|employee|customer|client|client name|patient|recipient|sender|beneficiary|account holder|accountholder|cardholder|applicant|borrower|lender|guarantor|witness|tenant|landlord|insured|policyholder|payee|payer|buyer|seller|vendor|counterparty|plaintiff|defendant|respondent|petitioner|interviewee|respondent name|participant|member|spouse|parent|guardian|emergency contact|manager|supervisor|analyst|economist|consultant|partner|principal|director|officer|agent|broker|representative|rep)`;

// what a person does in a sentence: "Thibodeaux said", "mike asked"
const SAID_WORDS = 'said|says|asked|asks|wrote|writes|told|tells|noted|notes|mentioned|replied|added|explained|confirmed|agreed|emailed|called|texted|thinks|thought|wants|wanted';
const SAID = new RegExp(`^(?:${SAID_WORDS})$`);
const CUE_BEFORE = /^(?:from|with|cc|ask|asked|ping|pinged|tell|told|thanks|thx|hey|hi|hello|yo|dear|w\/)$/;
const DETERMINER = /^(?:the|a|an|this|that|these|those|my|your|his|her|its|our|their|each|every|any|some|no)$/i;

const TOKEN = /[\p{L}][\p{L}'’.-]*/gu;
const isCap = (t) => /^\p{Lu}/u.test(t);
// trailing dots, apostrophes and hyphens, counted by a loop: a regex for them was quadratic on a long run of them
const tail = (t) => { let k = t.length; while (k > 0 && ".'’-".includes(t[k - 1])) k--; return t.length - k; };
const bare = (t) => { const u = t.replace(/['’]s$/i, ''); return u.slice(0, u.length - tail(u)).toLowerCase(); };
const initial = (t) => /^\p{Lu}\.?$/u.test(t);

/** The fold's word tokens: { t (folded text), a, b (fold offsets), sentence (starts a sentence or line) }. */
function tokens(f) {
  const out = [];
  for (const m of f.folded.matchAll(TOKEN)) {
    const before = f.folded.slice(Math.max(0, m.index - 3), m.index);
    out.push({ t: m[0], a: m.index, b: m.index + m[0].length, sentence: m.index === 0 || /(?:[.!?:]\s+|\n\s*)$/.test(before) || /^\s*$/.test(before) });
  }
  return out;
}

/** Whether a document is mostly capitals, where capitalization says nothing. */
const shouting = (toks) => toks.filter((x) => x.t.length > 2 && x.t === x.t.toUpperCase()).length > toks.filter((x) => x.t.length > 2).length * 0.6;

export function detectNames(f, on, spanOf) {
  if (!LISTS) throw new Error('name lists not loaded: call setNameLists(data/names.json)');
  const out = [];
  const toks = tokens(f);
  const loud = shouting(toks);
  const isFirst = (t) => LISTS.first.has(bare(t));
  const isLast = (t) => LISTS.last.has(bare(t)) || (/-/.test(t) && bare(t).split('-').some((p) => LISTS.last.has(p)));
  const capish = (t) => isCap(t) && !NOT_FIRST.has(bare(t));
  const push = (type, i, j, rule) => {
    const [start, end] = spanOf(f, toks[i].a, toks[j].b - (/[.]$/.test(toks[j].t) && !initial(toks[j].t) ? 1 : 0));
    out.push({ start, end, type, category: type === 'ORG' ? 'orgs' : 'names', source: rule });
  };
  // tokens i..j sit on one line, separated by spaces (or a comma for LAST, FIRST)
  const joined = (i, j, sep = /^[ \t]+$/) => {
    for (let k = i; k < j; k++) {
      if (!sep.test(f.folded.slice(toks[k].b, toks[k + 1].a))) return false;
      // ...except titles, initials (J.P.), St., Mt., Ft., Bros., and a company abbreviation before another suffix (Co. Ltd).
      // Anything else ending a sentence ("Cocodrie Shipyards. Thibodeaux said", "Egret LLC. Maria") never joins the next one.
      const w = toks[k].t;
      if (/\.$/.test(w) && w.length > 2 && !/\..*\./.test(w) && !HONORIFIC.has(bare(w)) && !PLACE_ABBREV.test(bare(w)) &&
        !(ORG_ABBREV.test(bare(w)) && ORG_SUFFIX.has(bare(toks[k + 1].t)))) return false;
    }
    return true;
  };

  for (let i = 0; i < toks.length; i++) {
    const t = toks[i].t;
    const lc = bare(t);

    // organizations: capitalized words (and connectors) ending in a suffix
    if (on.orgs && ORG_SUFFIX.has(lc.replace(/\.$/, '')) && isCap(t) && i > 0) {
      let s = i;
      // "of", "for", "de" join only after a word that names an institution (Bank of, University of), never a person
      // ("Maria Thibodeaux of Egret Energy LLC" is a person and a company)
      const crosses = (k) => CONNECT.has(bare(toks[k].t)) && k - 1 >= 0 && isCap(toks[k - 1].t) &&
        (/^(?:&|and|y)$/.test(bare(toks[k].t)) || ORG_SUFFIX.has(bare(toks[k - 1].t)) || /^(?:the)$/.test(bare(toks[k].t)));
      while (s > 0 && joined(s - 1, s, s === i ? /^[ \t]*,?[ \t]+$/ : /^[ \t]+$|^[ \t]*&[ \t]*$/) && (capish(toks[s - 1].t) || crosses(s - 1)) && i - s < 6) s--;
      while (s < i && CONNECT.has(bare(toks[s].t))) s++;
      // Chief Financial Officer, Senior Credit Analyst: a job, not a company
      if (s < i && !(toks[i + 1] && joined(i, i + 1) && isCap(toks[i + 1].t) && JOB.test(bare(toks[i + 1].t)))) push('ORG', s, i, 'org-suffix');
    }
    if (!on.names) continue;

    // Dr. Jane Doe, Mr Smith
    if (HONORIFIC.has(lc.replace(/\.$/, '')) && isCap(t)) {
      let j = i + 1;
      // the Office of the CFO. Steps 1 to 4
      if (/^\./.test(f.folded.slice(toks[i].b - (/\.$/.test(t) ? 1 : 0))) && !TITLE_ABBREV.test(lc.replace(/\.$/, ''))) continue;
      while (j < toks.length && j - i <= 3 && joined(j - 1, j, /^\.?[ \t]+$/) && isCap(toks[j].t) && !NOT_FIRST.has(bare(toks[j].t))) j++;
      if (j > i + 1 && !JOB.test(bare(toks[j - 1].t))) push('PERSON', i + 1, j - 1, 'honorific'); // Chief Hopper, not Chief Financial Officer
      continue;
    }

    // chat is often all lower case: "greg said", "loop in sam and marcus". There a known first name counts when it is
    // not also a word. One that is a word ("mike", "ray") counts by what is around it: a known surname that is not a
    // word after it ("mike donnelly"), "said" and the like ("mike said"), a possessive ("mike's team"), a greeting or
    // "from", "with", "ask" before it ("hey ben", "email from mike"), "to" with nothing after it ("escalate to mike"),
    // or "can you" after it at the start ("kat can you"). A known surname right after joins it ("kate russo").
    if (/^\p{Ll}+(?:['’]s)?\.?$/u.test(t) && lc.length > 1 && LISTS.first.has(lc) && (lc.length > 2 || !WORDISH.has(lc))) {
      const n = toks[i + 1], p = i > 0 && /^[ \t]+$/.test(f.folded.slice(toks[i - 1].b, toks[i].a)) ? toks[i - 1].t : '';
      const close = n && joined(i, i + 1) && /\p{Ll}$/u.test(t);
      const surname = close && /^\p{Ll}+(?:['’]s)?\.?$/u.test(n.t) && LISTS.last.has(bare(n.t)) && !WORDISH.has(bare(n.t)) && !AMBIGUOUS.has(bare(n.t));
      const plain = !WORDISH.has(lc) && !AMBIGUOUS.has(lc) && lc.length > 2;
      const after = f.folded.slice(toks[i].b, toks[i].b + 12);
      // a title in lower case ("the judge's ruling") is a title
      const cued = !AMBIGUOUS.has(lc) && !HONORIFIC.has(lc) && (/['’]s$/.test(t)
        || (close && SAID.test(n.t) && !DETERMINER.test(p))
        || CUE_BEFORE.test(p)
        || (p === 'to' && /^(?:[ \t]*(?:[.?!,;:)]|$|\n)|[ \t]+and\b)/.test(after))
        || (toks[i].sentence && close && /^(?:can|could|would|did|do|are|you|u)$/.test(n.t)));
      // a greeting names whoever follows it, even "hey jordan"
      const greeted = /^(?:hey|hi|hello|yo|dear)$/.test(p) && !NOT_FIRST.has(lc);
      if (plain || surname || cued || greeted) {
        push('PERSON', i, surname ? i + 1 : i, 'first-name');
        if (surname) i++;
        continue;
      }
    }
    if (!isCap(t) || NOT_FIRST.has(lc)) continue;

    // Morgan City, Lafayette Parish, San Antonio: a place, not a person
    if (beforePlace(f.text, toks[i].b) || (i && /^(?:San|Santa|Los|Las)$/.test(toks[i - 1].t) && joined(i - 1, i))) continue;

    // First [M.] Last
    // in a text that is not all capitals, EDI and ROI are acronyms, not Edi and Roi
    if (isFirst(t) && (loud ? isLast(toks[i + 1]?.t ?? '') : !/^\p{Lu}{2,4}\.?$/u.test(t))) {
      let j = i + 1;
      if (j < toks.length && initial(toks[j].t) && joined(i, j)) j++;
      let k = j;
      while (k < toks.length && k - j < 2 && joined(k - 1, k) && isCap(toks[k].t) && !NOT_FIRST.has(bare(toks[k].t)) && !ORG_SUFFIX.has(bare(toks[k].t))) k++;
      if (k > j && PLACE_WORD.has(bare(toks[k - 1].t))) { i = k - 1; continue; } // Grand Isle Beach
      if (k > j) {
        push('PERSON', i, k - 1, 'first-last');
        i = k - 1;
        continue;
      }
      // a word followed by a colon is a label ("Author:"), not a person
      if (!AMBIGUOUS.has(lc) && lc.length > 2 && !/^\p{Lu}+$/u.test(t) && !/^\s*:/.test(f.folded.slice(toks[i].b, toks[i].b + 2))) push('PERSON', i, i, 'first-name');
      continue;
    }
    // Xiomara Ruiz: any capitalized word before a known surname; Hansjürgen O. Ebert, with a middle initial between
    const n = toks[i + 1];
    const mid = n && /^\p{Lu}\.$/u.test(n.t) && toks[i + 2] && joined(i, i + 2) && !/^\p{Lu}+$/u.test(t);
    const sn = mid ? toks[i + 2] : n;
    // at a sentence's start capitalization says nothing, so the first word must then be a known first name
    if (sn && (mid || joined(i, i + 1)) && isCap(sn.t) && isLast(sn.t) && !/^(?:parish|county|city|township|borough)$/.test(bare(sn.t)) && !AMBIGUOUS.has(bare(sn.t)) && !JOB.test(bare(sn.t)) && !ORG_SUFFIX.has(bare(sn.t)) && lc.length > 1 && !loud && (!toks[i].sentence || isFirst(t))) {
      push('PERSON', i, mid ? i + 2 : i + 1, 'surname');
      i += mid ? 2 : 1;
      continue;
    }
    // RUIZ, XIOMARA and Ruiz, Xiomara
    if (n && joined(i, i + 1, /^[ \t]*,[ \t]*$/) && isLast(t) && isFirst(n.t) && isCap(n.t)) {
      push('PERSON', i, i + 1, 'last-first');
      i++;
    }
  }

  // a name written for a machine: Maria_Thibodeaux, Maria-Thibodeaux, Maria.Thibodeaux, THIBODEAUX_MARIA,
  // /clients/Maria_L_Thibodeaux/. A separator does not make it another name, so the whole name goes, not just the
  // first one. Both halves must be known names, a first name that is not also a word ("MAX_PAGE", "Grant_Date") and
  // a surname, so "Sales-Marketing" and "Zero-Day" stay. All lower case is a username (detectHandles). Where a word
  // at either end is also part of a name written with a space ("Rebecca Stein/Diane Osei"), those are two people.
  if (on.names) {
    const PART = String.raw`\p{L}[\p{L}'’]*`;
    const named = (a, b) => LISTS.first.has(bare(a)) && !AMBIGUOUS.has(bare(a)) && LISTS.last.has(bare(b));
    const pair = (a, b) => isCap(a) && isCap(b) && !NOT_FIRST.has(bare(a)) && !NOT_FIRST.has(bare(b)) && (named(a, b) || named(b, a));
    const nameWord = (w) => !!w && isCap(w[1]) && !NOT_FIRST.has(bare(w[1])) && (LISTS.first.has(bare(w[1])) || LISTS.last.has(bare(w[1])));
    for (const m of f.folded.matchAll(new RegExp(String.raw`(?<![\p{L}'’@])${PART}(?:[_\/\\+.-]${PART})+(?![\p{L}'’@])`, 'gu'))) {
      // its words with their offsets; an initial may sit between the halves (Maria_L_Thibodeaux)
      const ws = [...m[0].matchAll(new RegExp(PART, 'gu'))].map((w) => ({ t: w[0], a: m.index + w.index, b: m.index + w.index + w[0].length }));
      const end = m.index + m[0].length;
      const outside = [nameWord(/(\p{L}[\p{L}'’]*)[ \t]+$/u.exec(f.folded.slice(Math.max(0, m.index - 40), m.index))),
        nameWord(/^[ \t]+(\p{L}[\p{L}'’]*)/u.exec(f.folded.slice(end, end + 40)))];
      const hit = ws.map(() => false);
      for (let k = 0; k + 1 < ws.length; k++) {
        const g = ws[k + 1].t.length === 1 && k + 2 < ws.length ? 2 : 1;
        if ((k === 0 && outside[0]) || (k + g === ws.length - 1 && outside[1])) continue;
        if (pair(ws[k].t, ws[k + g].t)) for (let x = k; x <= k + g; x++) hit[x] = true;
      }
      for (let k = 0; k < ws.length; k++) {
        if (!hit[k]) continue;
        let e = k;
        while (e + 1 < ws.length && hit[e + 1]) e++;
        const [start, end] = spanOf(f, ws[k].a, ws[e].b);
        out.push({ start, end, type: 'PERSON', category: 'names', source: 'first-last' });
        k = e;
      }
    }
  }

  // nicknames: Camille "Cam" Dubois, Rajesh (Raj) Patel, Camille Dubois (Cam), Jennifer Park (goes by Jen). The nickname
  // is the same person, so it takes the full name's placeholder (`name`) and is found again on its own. The first name
  // must be a known one, and the nickname a known first name or start with the same two letters, so "Kendall Square
  // (Cambridge)" and "Sam Okafor (Sportswear)" stay.
  if (on.names) {
    const W = String.raw`\p{Lu}[\p{Ll}'’-]+(?:\p{Lu}[\p{Ll}'’-]+)?`; // DiMartino, McLeod
    const nick = (first, n) => (isFirst(n) && !AMBIGUOUS.has(bare(n))) || bare(first).slice(0, 2) === bare(n).slice(0, 2);
    const add = (a, b, name) => { const [start, end] = spanOf(f, a, b); out.push({ start, end, type: 'PERSON', category: 'names', source: 'nickname', name }); };
    for (const m of f.folded.matchAll(new RegExp(String.raw`(?<![\p{L}'’-])(?<a>${W})[ \t]+["“'‘(](?<n>\p{Lu}\p{Ll}+)["”'’)][ \t]+(?<b>${W})(?![\p{L}])`, 'dgu'))) {
      if (isFirst(m.groups.a) && nick(m.groups.a, m.groups.n)) add(m.index, m.index + m[0].length, `${m.groups.a} ${m.groups.b}`);
    }
    for (const m of f.folded.matchAll(new RegExp(String.raw`(?<![\p{L}'’-])(?<a>${W}(?:[ \t]+${W}){1,2})[ \t]+\((?:goes by[ \t]+)?["“]?(?<n>\p{Lu}\p{Ll}+)["”]?\)`, 'dgu'))) {
      const a = m.groups.a;
      if (!isFirst(a.split(/[ \t]+/)[0]) || !nick(a, m.groups.n) || a.split(/[ \t]+/).some((w) => NOT_FIRST.has(bare(w)) || ORG_SUFFIX.has(bare(w)))) continue;
      add(m.indices.groups.a[0], m.indices.groups.a[1], a);
      add(m.indices.groups.n[0], m.indices.groups.n[1], a);
    }
  }

  // label lines, greetings and sign-offs: the capitalized words after them, whatever they are
  const after = [
    new RegExp(String.raw`(?:^|\n)[ \t>*-]*${LABEL}[ \t]*[:\-–][ \t]*(?<v>[\p{Lu}][\p{L}'’.-]*(?:[ \t]+(?:[\p{Lu}][\p{L}'’.-]*|&|and|of)){0,5})`, 'dgiu'),
    // a greeting starts the text, a line or a sentence (only spaces after the full stop: \s* there was quadratic on blank lines)
    /(?:^|[\n.!?][ \t]*)[*_#> \t]*(?:dear|hi|hello|hey|good morning|good afternoon|thanks|thank you|attn:?)[ \t]+(?<v>[\p{Lu}][\p{L}'’-]+(?:[ \t]+[\p{Lu}][\p{L}'’-]+){0,2})[ \t]*[,:!\n]/dgiu,
    // "Thibodeaux said": a known surname alone, as the one who said or did something (Mr. and Ms. are caught above)
    new RegExp(String.raw`(?<![\p{L}'’.-])(?<v>[\p{Lu}][\p{Ll}'’][\p{L}'’-]*)(?=[ \t]+(?:${SAID_WORDS})\b)`, 'dgu'),
    /(?:sincerely|regards|best|best regards|kind regards|warm regards|warmly|thanks|thank you|cheers|respectfully|yours truly|cordially)[ \t]*,?[ \t]*\n+[ \t]*(?<v>[\p{Lu}][\p{L}'’.-]*(?:[ \t]+[\p{Lu}][\p{L}'’.-]*){0,3})[ \t]*(?=\n|$)/dgiu,
    // "my name is Maria Thibodeaux", "a client named Remy"
    /(?<![\p{L}])(?:[Nn]ame[ \t]+is|[Nn]ame['’]s)[ \t]+(?<v>\p{L}[\p{L}'’-]+(?:[ \t]+\p{L}[\p{L}'’-]+){0,2})/dgu,
  ];
  for (const re of after) {
    for (const m of f.folded.matchAll(re)) {
      let [a, b] = m.indices.groups.v;
      let v = m.groups.v;
      // a title stays in the text: "Prepared by: Dr. [PERSON_1]"
      const title = v.match(/^([\p{L}]+)\.?\s+(?=\p{Lu})/u);
      if (title && HONORIFIC.has(title[1].toLowerCase())) [a, v] = [a + title[0].length, v.slice(title[0].length)];
      if (!v.trim() || HONORIFIC.has(v.trim().replace(/\.$/, '').toLowerCase())) continue; // a title alone names no one
      if (NOT_FIRST.has(bare(v.split(/\s+/)[0]))) continue;
      if (re === after[4] && /^\p{Lu}/u.test(v)) { v = v.match(/^\p{Lu}[\p{L}'’-]*(?:[ \t]+\p{Lu}[\p{L}'’-]*)*/u)[0]; b = a + v.length; }
      // in lower case ("hi team", "hey there") only a known name counts: "hi maria", "cc: remy"; the words after it
      // count while they are surnames and not words ("my name is maria thibodeaux and i ...")
      if (/^\p{Ll}/u.test(v)) {
        const ws = v.split(/([ \t]+)/);
        if (!isFirst(ws[0]) && !isLast(ws[0])) continue;
        let k = 2;
        while (k < ws.length && /^\p{Ll}/u.test(ws[k]) && isLast(ws[k]) && !WORDISH.has(bare(ws[k])) && !AMBIGUOUS.has(bare(ws[k]))) k += 2;
        v = ws.slice(0, k - 1).join('');
        b = a + v.length;
      }
      if (re === after[2] && !isLast(v)) continue; // the "said" rule needs a known surname
      const last = bare(v.split(/\s+/).pop());
      const type = ORG_SUFFIX.has(last) ? 'ORG' : 'PERSON';
      if ((type === 'ORG' && !on.orgs) || (type === 'PERSON' && !on.names)) continue;
      const [start, end] = spanOf(f, a, b);
      out.push({ start, end, type, category: type === 'ORG' ? 'orgs' : 'names', source: 'label' });
    }
  }
  // a message that opens or closes with names alone: "Ray,\n\n", "Ray and Greg,", "Cam — one-pager attached", and a
  // last line "—Ben" or "Grace". Each must be a known first name or surname.
  if (on.names) {
    const known = (w) => isFirst(w) || isLast(w) || /^\p{Lu}$/u.test(w);
    const NAME = String.raw`\p{Lu}[\p{Ll}'’-]*`;
    const lists = [
      new RegExp(String.raw`^[ \t]*(?:(?:hi|hey|hello|dear)[ \t]+)?(?<v>${NAME}(?:(?:,[ \t]*|,?[ \t]+and[ \t]+)${NAME}){0,4})[ \t]*(?:,[ \t]*(?=\n)|[—–][ \t])`, 'dgiu'),
      new RegExp(String.raw`\n[ \t]*\n[ \t]*[—–-]?[ \t]*(?<v>${NAME}(?:[ \t]+${NAME})?)[ \t]*$`, 'dgu'),
    ];
    for (const re of lists) {
      const m = re.exec(f.folded);
      if (!m) continue;
      const [a] = m.indices.groups.v;
      for (const w of m.groups.v.matchAll(new RegExp(NAME, 'gu'))) {
        if (!/^\p{Lu}/u.test(w[0]) || !known(w[0]) || NOT_FIRST.has(bare(w[0])) || HONORIFIC.has(bare(w[0]))) continue;
        const [start, end] = spanOf(f, a + w.index, a + w.index + w[0].length);
        out.push({ start, end, type: 'PERSON', category: 'names', source: 'label' });
      }
    }
  }

  // VistaWave, CreditChirp, LuminAd: a CamelCase word in prose is nearly always a company or product name. Surnames
  // (LeBlanc, McDonald) are left to the name rules, and a few products everyone names stay.
  if (on.orgs) {
    for (const m of f.folded.matchAll(/(?<![\p{L}\p{N}@._\/-])\p{Lu}\p{Ll}+(?:\p{Lu}\p{Ll}*)+(?![\p{L}\p{N}@_\/-]|\.[a-z])/gu)) {
      const w = m[0].toLowerCase();
      if (PRODUCTS.has(w) || LISTS.last.has(w) || /^(?:your|my|our)\p{Lu}/u.test(m[0]) || /tech$/.test(w)) continue;
      // a field name, not a value: <TradeDate>, </TradeDate>, "TradeDate": ..., TradeDate = ..., TradeDate: ...
      if (f.folded[m.index - 1] === '<' || f.folded[m.index - 1] === '/' || /^"?\s*[:=>]/.test(f.folded.slice(m.index + m[0].length, m.index + m[0].length + 3))) continue;
      const [start, end] = spanOf(f, m.index, m.index + m[0].length);
      out.push({ start, end, type: 'ORG', category: 'orgs', source: 'camel' });
    }
    for (const [a, b] of knownCompanies(f.folded)) {
      const [start, end] = spanOf(f, a, b);
      out.push({ start, end, type: 'ORG', category: 'orgs', source: 'company' });
    }
  }
  return out;
}

// Well-known companies (companies.js) by their first word, longest name first, so each place in a text is one lookup
let KNOWN_COS = null;
function companyIndex() {
  const index = new Map();
  const ordinary = (w) => w.length < 3 || isOrdinaryWord(w) || LISTS.first.has(w) || LISTS.last.has(w);
  for (const line of COMPANIES.split('\n')) for (const name of new Set([line, line.normalize('NFKD').replace(/\p{M}/gu, '')])) {
    const lower = name.toLowerCase(), first = /^[\p{L}\p{N}]+/u.exec(lower)[0];
    if (PRODUCTS.has(lower)) continue;
    // written in lower case in chat (deere, coca-cola): only a name that can't be ordinary words
    const anyCase = !/^(?:intel|workday)$/.test(lower) && lower.length >= 5 && lower.split(/[^\p{L}\p{N}]+/u).some((w) => w.length >= 4 && !ordinary(w));
    if (!index.has(first)) index.set(first, []);
    index.get(first).push({ name, lower, anyCase });
  }
  for (const l of index.values()) l.sort((a, b) => b.name.length - a.name.length);
  return index;
}
function* knownCompanies(text) {
  KNOWN_COS ??= companyIndex();
  let done = 0;
  for (const m of text.matchAll(/(?<![\p{L}\p{N}@._-])[\p{L}\p{N}]+/gu)) {
    if (m.index < done) continue;
    for (const c of KNOWN_COS.get(m[0].toLowerCase()) ?? []) {
      const end = m.index + c.name.length, seen = text.slice(m.index, end);
      const caps = seen === c.name || (c.name.length > 3 && seen === c.name.toUpperCase());
      if (!(caps || (c.anyCase && seen.toLowerCase() === c.lower)) || /^(?:[\p{L}\p{N}@_]|\.[a-z])/u.test(text.slice(end, end + 2))) continue;
      yield [m.index, done = end];
      break;
    }
  }
}

// Strict mode's allow-list: ordinary English words (SCOWL, src/common-words.js) and the words the rules above know
let WORDS = null;
const wordSets = () => WORDS ??= {
  known: new Set([...NOT_FIRST, ...HONORIFIC, ...PLACE_WORD, ...ORG_SUFFIX, ...PRODUCTS]),
  core: new Set(CORE_WORDS.split(' ')),
  common: new Set(COMMON_WORDS.split(' ')),
};

/**
 * Strict mode: every word that may be a name and is not an ordinary word. A word written with a capital (Thibodeaux,
 * IBM, McDonald) is hidden unless it is an ordinary word; a word in lower case only when it is on the name lists
 * (thibodeaux). A word that is also a name counts as ordinary only when it is one of the most common words (drew,
 * park, spring), and a capitalized first name not even then (Drew, Matt), unless the rules above already know it as
 * a word and it is one (Will, Grace, Ray; but Ben and Jordan are hidden), and even those inside a sentence or alone on
 * a line. Words next to each other on one line become one value, so "Maria Thibodeaux" stays one placeholder.
 */
export function detectStrict(f, on, spanOf) {
  if (!on.names) return [];
  const { known, core, common } = wordSets();
  const isWord = (w, cap) => {
    if (known.has(w)) return true;
    const word = core.has(w) || common.has(w);
    if (!LISTS.first.has(w) && !LISTS.last.has(w)) return !cap || word;
    if (AMBIGUOUS.has(w) && word) return true;
    return core.has(w) && !(cap && LISTS.first.has(w));
  };
  // each part of Jean-Luc and Smith-Jones on its own; well-known and Non-Disclosure stay
  const hidden = (t) => { const u = t.replace(/['’]s$/i, ''); return u.slice(0, u.length - tail(u)).replace(/’/g, "'").split('-').some((p) => {
    const w = p.replace(/\./g, '').toLowerCase();
    if (w.length < 2) return false;
    return !isWord(w, /\p{Lu}/u.test(p));
  }); };
  const toks = tokens(f);
  const hide = toks.map((x) => hidden(x.t));
  const gap = (i) => f.folded.slice(toks[i].b, toks[i + 1].a);
  // the next word is on the same line, after spaces only, and this one does not end a sentence or own the next
  const next = (i) => i + 1 < toks.length && /^[ \t]+$/.test(gap(i)) && (!/\.$/.test(toks[i].t) || initial(toks[i].t)) && !/['’]s$/i.test(toks[i].t);
  const firstName = (t) => LISTS.first.has(bare(t)) && !known.has(bare(t));
  const alone = (x) => /(?:^|\n)[ \t>*_#-]*$/.test(f.folded.slice(Math.max(0, x.a - 40), x.a)) && /^[,.!]?[ \t]*(?:\r?\n|$)/.test(f.folded.slice(x.b, x.b + 4));
  for (let i = 0; i < toks.length; i++) {
    if (hide[i]) continue;
    const x = toks[i];
    // a first name that is also a word (Ray, Will, Grace) is a name where its capital says so: inside a sentence, or
    // alone on its line (a greeting, a signature)
    if (isCap(x.t) && firstName(x.t) && (!x.sentence || alone(x))) hide[i] = true;
    // a nickname in quotes or brackets after a hidden word: Camille "Cam" Dubois, Camille Dubois (Cam)
    else if (i > 0 && hide[i - 1] && isCap(x.t) && /^[ \t]*["“‘'(]$/.test(gap(i - 1)) && /^["”’')]/.test(f.folded.slice(x.b, x.b + 1))) hide[i] = true;
  }
  // an initial or a first name right before a hidden word is part of that name: A. D. Goldberg, bob maddox
  for (let i = toks.length - 2; i >= 0; i--) if (!hide[i] && hide[i + 1] && next(i) && (/^\p{Lu}\.$/u.test(toks[i].t) || firstName(toks[i].t))) hide[i] = true;
  // and an initial between two hidden words joins them: Xiomara L Ruiz
  for (let i = 1; i + 1 < toks.length; i++) if (!hide[i] && hide[i - 1] && hide[i + 1] && initial(toks[i].t) && next(i - 1) && next(i)) hide[i] = true;
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    if (!hide[i]) continue;
    let j = i;
    while (next(j) && hide[j + 1]) j++;
    const [start, end] = spanOf(f, toks[i].a, toks[j].b - (initial(toks[j].t) ? 0 : tail(toks[j].t)));
    out.push({ start, end, type: 'NAME', category: 'names', source: 'strict' });
    i = j;
  }
  return out;
}

/** Usernames made of a person's name: maria.perez, p.barnhill, christopher_bogner, celinalauzardo, ChrisHollisterX. */
export function detectHandles(f, on, spanOf) {
  if (!on.contact) return [];
  const out = [];
  const known = (w) => LISTS.first.has(w) || LISTS.last.has(w);
  const push = (a, b) => {
    const [start, end] = spanOf(f, a, b);
    out.push({ start, end, type: 'HANDLE', category: 'contact', source: 'handle' });
  };
  // separated: a name (or an initial) then a separator then 3 or more letters
  for (const m of f.folded.matchAll(/(?<![\p{L}\p{N}@._-])([a-z]{1,20})[._-]([a-z]{3,20})\d{0,4}(?![\p{L}\p{N}@_-]|\.[a-z])/gu)) {
    const [a, b] = [m[1], m[2]];
    if (((a.length === 1 && known(b)) || (known(a) && !AMBIGUOUS.has(a) && a.length >= 3)) && (known(b) || b.length >= 4)) push(m.index, m.index + m[0].length);
  }
  // glued: a first name then a surname, both known
  for (const m of f.folded.matchAll(/(?<![\p{L}\p{N}@._-])[a-z]{8,32}\d{0,4}(?![\p{L}\p{N}@_-]|\.[a-z])/gu)) {
    const w = m[0].replace(/\d+$/, '');
    for (let k = 3; k <= w.length - 3; k++) {
      if (LISTS.first.has(w.slice(0, k)) && !AMBIGUOUS.has(w.slice(0, k)) && LISTS.last.has(w.slice(k))) { push(m.index, m.index + m[0].length); break; }
    }
  }
  // camel case: ChrisHollister, ChrisHollisterX, MariaP_88
  for (const m of f.folded.matchAll(/(?<![\p{L}\p{N}@._-])([A-Z][a-z]{2,15})([A-Z][a-z]{2,20})[A-Z0-9_]{0,5}(?![\p{L}\p{N}@_-])/gu)) {
    if (LISTS.first.has(m[1].toLowerCase()) && LISTS.last.has(m[2].toLowerCase())) push(m.index, m.index + m[0].length);
  }
  return out;
}

/** The significant words of a person's or organization's name, for finding it again alone ("Smith", "Teche"). A year
 *  is not one: CLM-2026-0788 would make every 2026 in the document part of that code, and dates come back wrong. */
export function nameParts(value) {
  return value.split(/[^\p{L}\p{N}'’]+/u).map(bare).filter((w) => w.length >= 3 && !/^(?:19|20)\d\d$/.test(w) && !ORG_SUFFIX.has(w) && !CONNECT.has(w) && !HONORIFIC.has(w) && !NOT_FIRST.has(w));
}

/** Whether a name part found at text[end] is the first word of a place: Morgan City, Lafayette Parish. */
export const beforePlace = (text, end) => {
  const m = /^[ \t]+([\p{L}]+)/u.exec(text.slice(end, end + 20));
  return !!m && PLACE_WORD.has(m[1].toLowerCase()) && /^\p{Lu}/u.test(m[1]);
};

/** The loaded name lists as arrays (for surrogate values). */
export const nameLists = () => (LISTS ? { first: [...LISTS.first], last: [...LISTS.last] } : null);

export const isNamePart = (w) => LISTS && (LISTS.first.has(w) || LISTS.last.has(w));

/** Whether a lower-case word is an ordinary English word (or one the rules know as a word): may, grace, hunter, holdings. */
export const isOrdinaryWord = (w) => { const { known, core, common } = wordSets(); return known.has(w) || core.has(w) || common.has(w); };
