// The rest of a value whose first part was found: the suite, town, postcode and country after a street, the numbers
// glued to a hidden prefix (TDF-219337), the escaped end of a link. Half a value left in still points to its owner.
import { isOrdinaryWord } from './names.js';
import { STATES, STATE_NAMES } from './patterns.js';

const UNITS = 'suite|ste|apt|apartment|flat|unit|bldg|building|floor|fl|room|rm|trailer|trlr|lot';
const cased = (list) => [list, list.toUpperCase(), list.replace(/(^|\|)(\w)/g, (_, a, b) => a + b.toUpperCase())].join('|'); // the towns need their capitals, so no i flag
const UNIT = String.raw`(?:${cased(UNITS)}|#)\.?[ \t]*#?[ \t]*(?:\p{N}[\p{L}\p{N}/-]{0,8}|\p{Lu}(?:-?\p{N}{1,5})?)(?![\p{L}\p{N}])|\d{1,3}(?:st|nd|rd|th)[ \t]+[Ff]loor\b|[NS][EW]\b`;
const POSTCODE = String.raw`(?:[A-Z]{1,2}\d[A-Z\d]?[ \t]?\d[A-Z]{2}|[A-Z]\d[A-Z][ \t]?\d[A-Z]\d|(?:[A-Z]{2}[ \t]?)?\d{5}(?:-\d{4})?)(?![\p{L}\p{N}])`;
const COUNTRY = String.raw`(?:U\.?S\.?A?\.?|U\.?K\.?|(?:the[ \t]+)?United[ \t]+(?:States(?:[ \t]+of[ \t]+America)?|Kingdom)|Canada|England|Scotland|Wales|Ireland|Australia|Germany|France|Spain|Italy|Netherlands|Belgium|Switzerland|Austria|India|Mexico|Singapore)(?![\p{L}\p{N}])`;
const PLACE = String.raw`\p{Lu}[\p{L}'’.-]*(?:[ \t]+\p{Lu}[\p{L}'’.-]*){0,2}`;
const SEP = String.raw`[ \t]*(?:[,/][ \t]*(?:\r?\n[ \t]*)?|\r?\n[ \t]*)`;
// one more part of an address: what proves it is one (a unit, a postcode, a country, a town with a postcode) and a bare town
const PART = new RegExp(String.raw`(?:${SEP}|[ \t]+)(?:(?<sure>(?:${UNIT})|(?:${PLACE}[ \t]+)?${POSTCODE}|${COUNTRY}|(?:${PLACE}[ \t]+|(?<=,[ \t]*))(?:${STATES}|${STATE_NAMES})(?![\p{L}\p{N}]))|(?<town>${PLACE}))`, 'yu');
const TOKEN = /[\p{L}\p{N}_-]/u;

function addressEnd(text, start, end) {
  if (!/\p{N}/u.test(text.slice(start, end))) return end;
  // 555 Eglinton Avenue West
  end += /^[ \t]+(?:North|South|East|West|(?:North|South)(?:east|west))(?![\p{L}\p{N}]|[ \t]+(?:Carolina|Dakota|Virginia))/u.exec(text.slice(end, end + 24))?.[0].length ?? 0;
  let at = end, sure = end, town = -1, coded = false;
  for (let i = 0; i < 6; i++) {
    PART.lastIndex = at;
    const m = PART.exec(text);
    if (!m) break;
    const gap = m[0].slice(0, m[0].length - (m.groups.sure ?? m.groups.town).length);
    if (m.groups.sure) {
      coded ||= /\d{4}|\d[A-Z]{2}$|\d[A-Z]\d$/.test(m.groups.sure);
      at = sure = m.index + m[0].length;
      town = -1;
      continue;
    }
    // a town: after a comma or on the next line, and not a word the sentence goes on with
    const words = m.groups.town.replace(/[.,]+$/, '').split(/[ \t]+/);
    if (!/[,/\n]/.test(gap) || (words.length === 1 && !/^\p{Lu}{2}$/u.test(words[0]) && isOrdinaryWord(words[0].toLowerCase()))) break;
    at = m.index + gap.length + m.groups.town.replace(/[.,]+$/, '').length;
    // it counts once a postcode or country follows, or alone on the street's own line, where nothing else follows it
    if (town === -1 && !/\n/.test(gap) && (coded || /^[ \t]*(?:[.;"')\]|<]|\r?\n|$)/.test(text.slice(at, at + 8)))) sure = at;
    town = at;
  }
  return sure;
}

// what a company's name goes on with: "Bank of Teche, N.A.", "Egret Limited and Subsidiaries", "SocioSpark Insights";
// not the word in the next column of a table
const ORG_MORE = /^(?:,?[ \t]+N\.?A\.?(?![\p{L}\p{N}])|[ \t]+(?:and|&)[ \t]+(?:Subsidiaries|Affiliates|Associates|Partners|Company|Co|Sons|Brothers)\b|(?: (?:Advertising|Advisors|Advisory|Analytics|Associates|Biotech|Capital|Cent(?:er|re)|Consulting|Environmental(?![ \t]+\p{Lu})|Foundation|Group|Holdings|Industries|Insights|International|Labs|Media|Partners|Services|Solutions|Studios|Tech|Technologies|Ventures)\b)+)/u;

/** Where a company's name found up to `end` ends. */
export const companyEnd = (text, end) => end + (ORG_MORE.exec(text.slice(end, end + 120))?.[0].length ?? 0);

/** Each span stretched over the rest of its value. `code` marks a name that turned out to be a piece of a code. */
export function widen(spans, text) {
  for (const s of spans) {
    if (s.type === 'ADDRESS') {
      if (!/\d/.test(text[s.start])) s.start -= /(?<![\p{L}\p{N}.,$€£])\d{1,5}[A-Za-z]?,?[ \t]+$/u.exec(text.slice(Math.max(0, s.start - 12), s.start))?.[0].length ?? 0; // the number of a street found by its name
      s.end = addressEnd(text, s.start, s.end);
    }
    if (s.type === 'ORG') s.end = companyEnd(text, s.end);
    while (s.end < text.length && /\p{L}/u.test(text[s.end]) && /\p{L}/u.test(text[s.end - 1])) s.end++; // never half a word
    if (s.type === 'URL') { const m = /^%[0-9a-f]{2}[^\s"'<>)\]]*/i.exec(text.slice(s.end, s.end + 2000)); if (m) s.end += m[0].length; }
    // numbers joined to a hidden prefix, or hidden letters inside a code: the whole code
    let a = s.start, b = s.end;
    while (b < text.length && b - s.end < 40 && TOKEN.test(text[b])) b++;
    while (a > 0 && s.start - a < 40 && TOKEN.test(text[a - 1])) a--;
    if ((text.slice(a, s.start) + text.slice(s.end, b)).replace(/\D/g, '').length >= 4) { s.start = a; s.end = b; s.code = true; }
  }
  return spans;
}
