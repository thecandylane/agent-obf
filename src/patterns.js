// Detectors for identifiers with a shape: contact details, government and financial numbers, addresses, network
// identifiers, record numbers, dates of birth and credentials. Each runs on the folded text (fold.js), so look-alike
// letters, other scripts' digits, odd dashes and invisible characters don't hide a match; the span it reports is the
// original's. A detector may name a `v` group: then only that part is replaced ("SSN: [SSN_1]").

import { CORE_WORDS, COMMON_WORDS } from './common-words.js';
import { isCompany, isNamePart, isOrdinaryWord } from './names.js';

export const CATEGORIES = {
  names: { label: 'People', on: true },
  orgs: { label: 'Organizations', on: true },
  contact: { label: 'Emails, phones, web addresses', on: true },
  gov: { label: 'SSNs, tax IDs, passports', on: true },
  finance: { label: 'Card, bank and account numbers', on: true },
  address: { label: 'Street addresses and places', on: true },
  network: { label: 'IP and MAC addresses', on: true },
  ids: { label: 'Record numbers and codes', on: true },
  dob: { label: 'Dates of birth', on: true },
  secrets: { label: 'Passwords, keys and tokens', on: true },
  dates: { label: 'All other dates', on: false },
  quasi: { label: 'Ages', on: false },
};

const B = String.raw`(?<![\p{L}\p{N}_])`; // nothing word-like before
const E = String.raw`(?![\p{L}\p{N}_])`; // nothing word-like after
// a capitalised word's start: not inside a word, nor after a dot, dash or apostrophe in one (St.Louis's "Louis"); a
// start after every inner dot of a long word made the place rules quadratic
const W = String.raw`(?<![\p{L}\p{N}_])(?<![\p{L}\p{N}_][.'-])`;
const MONTH = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?`;
const DATE = String.raw`(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|${MONTH}\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}|\d{1,2}(?:st|nd|rd|th)?\s+${MONTH},?\s+\d{4})`;
export const STATES = 'AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|PR|GU|VI';
export const STATE_NAMES = 'Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming|District of Columbia|Puerto Rico';
const STREET = 'street|st|avenue|ave|boulevard|blvd|road|rd|drive|dr|lane|ln|court|ct|way|highway|hwy|parkway|pkwy|place|pl|square|sq|squares|terrace|ter|circle|cir|trail|trl|loop|run|pike|row|alley|aly|plaza|plz|crossing|xing|expressway|expy|freeway|fwy|turnpike|tpke|causeway|cswy|commons|cove|cv|bend|point|pt|ridge|walk|path';
const STREET_MORE = 'Annex|Arcade|Bayou|Beach|Bluffs?|Bottom|Branch|Bridge|Brooks?|Burgs?|Bypass|Camp|Canyon|Cape|Centers?|Circles|Cliffs?|Club|Corners?|Course|Courts|Coves|Creek|Crescent|Crest|Crossroads?|Curve|Dale|Dam|Divide|Drives|Estates?|Extensions?|Falls?|Ferry|Fields?|Flats?|Fords?|Forest|Forges?|Forks?|Fort|Gardens?|Gateway|Glens?|Greens?|Groves?|Harbors?|Haven|Heights|Hills?|Hollow|Inlet|Islands?|Isle|Junctions?|Keys?|Knolls?|Lakes?|Land|Landing|Lights?|Loaf|Locks?|Lodge|Mall|Manors?|Meadows?|Mews|Mills?|Mission|Motorway|Mount|Mountains?|Neck|Orchard|Oval|Overpass|Parks?|Parkways|Pass|Passage|Pines?|Plains?|Points|Ports?|Prairie|Radial|Ramp|Ranch|Rapids?|Rest|Ridges|River|Roads|Route|Rue|Shoals?|Shores?|Skyway|Springs?|Spurs?|Stravenue|Stream|Streets|Summit|Throughway|Trace|Track|Trafficway|Trailer|Tunnel|Underpass|Unions?|Valleys?|Viaduct|Views?|Villages?|Ville|Vista|Walks|Wall|Ways|Wells?';
// a house number, or two of them ("12-14", "12 1/2"): not the end of a phone number, a date or a time
const HOUSE = String.raw`(?!(?<=(?<![:\d])\d\d?:)[0-5]\d(?!\d))(?:(?<!\d[-–/.)]?[ \t]?)\d{1,6}[A-Z]?[-–/&]\d{1,6}[A-Z]?|(?<!\d[-–/.])\d{1,6}[A-Z]?|(?<=\d[-–/&])\d{1,3}[A-Z]?)(?:[ \t]\d\/\d)?(?![ \t]*[ap]\.?[ \t]?m\b)`;
// the words of a street go on past this place: it is no street word that ends its line or sentence, nor another sentence's end
const GOES_ON = String.raw`(?!(?:${STREET})\b(?:\.?[ \t]*\n\s*(?!(?:${STREET})\b)|(?<=\p{L}{4})\.\s|(?<!hwy)\.\s+\d)|(?!capt|prof|msgr|pres|cmdr|lieut)\p{L}{4,}\.\s)`;
// the word that ends a street's name: not "by road", "on the way", nor "Dr. Hale" on a line of its own or after a date
const TYPE = String.raw`(?<!\b(?:to|by|of|for|from|with|and|per|in|at|on|is|was|an|or|basis|took|takes?|taking)\s+)(?<!\p{L}\s+the\s+)(?<!\d\s+the\s+(?<=(?:\p{L}{3,9}\.?|,)\s+\d{4}\s+the\s+))(?!(?<=\n[ \t]*)dr\.[ \t]+\p{L}[\p{L}'’-]*\b(?!,[ \t]*[a-z]{2}[ \t]+\d))(?!(?<=\d\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\p{L}*\.?\s+)(?:dr|st)\.)(?:${STREET})\b`;
// a phone number goes on over a line break only while it is not whole yet, and never into a list's "2."
const WRAP = String.raw`(?<!(?:\d[ \t().-]{0,3}){10}|(?<!\d)\d{3}[-. ]\d{4}|\d{3}-\d\d-\d{4})\n(?!\d{1,2}[.)]\s)`;
const UNIT = String.raw`(?:\s*,?\s*(?:suite|ste|apt|apartment|unit|bldg|building|floor|fl|room|rm|#)\.?\s*#?\s*[\p{L}\p{N}-]{1,8})?`;
const JOINED_STREET = String.raw`\p{Lu}\p{Ll}{2,24}(?:stra(?:ß|ss)e|str\.|gasse|platz|allee|weg|damm|ufer|straat|steeg|laan|gracht|plein|dijk|kade|(?<!Note|Launch|Key|Touch|Think|Mouse|Track|Scratch|Foot|Heli)pad|gatan|gata|v[äa]gen|vej|veien|gade)(?![\p{L}\p{N}_])`;
// Words that label a record number. The number after one is replaced whatever its shape.
const ID_LABEL = String.raw`(?:account|acct|a\/c|policy|member|customer|client|employee|emp|staff|patient|mrn|medical record|case|claim|invoice|order|loan|mortgage|license|licence|dl|driver'?s license|passport|permit|badge|student|reference|ref|tracking|ticket|confirmation|booking|reservation|vin|serial|certificate|registration|routing|aba|rtn|swift|bic|sort code|iban|tax id|tin|itin|ein|npi|dea|medicare|medicaid|insurance|subscriber|group|plan|contract|file|matter|docket|record|id|identifier|identification)`;

/** Luhn's checksum, for card numbers. */
export function luhn(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = +digits[digits.length - 1 - i];
    if (i % 2) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return digits.length >= 13 && sum % 10 === 0;
}

/** ISO 13616's mod-97 check, for IBANs. */
export function ibanOk(s) {
  const v = s.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(v)) return false;
  const n = (v.slice(4) + v.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let r = 0;
  for (const c of n) r = (r * 10 + +c) % 97;
  return r === 1;
}

/** The ABA routing number checksum. */
export const abaOk = (d) => /^\d{9}$/.test(d) && (3 * (+d[0] + +d[3] + +d[6]) + 7 * (+d[1] + +d[4] + +d[7]) + (+d[2] + +d[5] + +d[8])) % 10 === 0;

const digits = (s) => s.replace(/\D/g, '');

// [type, category, regex, check?]. Every regex is global with indices (the d flag) and Unicode (u).
const R = (src, flags = '') => new RegExp(src, `dgu${flags}`);

// --- credentials: ref-radar's secrets.ts rules (round 83), ported as they are -----------------------------------------
const START = String.raw`(?<![A-Za-z0-9])`;
const NOT_A_VALUE = String.raw`(?!\$[{(]|\$(?!(?:[A-Za-z0-9]*_)*(?:[A-Za-z0-9]*\d[A-Za-z]+\d|(?=[A-Za-z0-9]*[A-Za-z])(?:[A-Za-z]*\d){4}))[A-Za-z_][A-Za-z0-9_]*(?![A-Za-z0-9!@#$%^&*_~.+/=-])|process\.env|os\.environ|env\.|<|\{\{|\[redacted)`;
const NAME = String.raw`(?:[\w.-]{0,60}?(?:password|passwd|passphrase|pwd|secrets?|token|api[_ -]?key|access[_ -]?key|private[_ -]?key|key[_-]base|credentials?|(?:account|shared[_ ]?access)[_ ]?key)|(?:[\w.-]{0,60}?[_.-])?pass)`;
const QUOTED = String.raw`(?<q>["'\x60])${NOT_A_VALUE}(?:(?!\k<q>)[^\n])*\k<q>`;
const VALUE = String.raw`(?:${QUOTED}|${NOT_A_VALUE}(?![|>][-+0-9]*[ \t]*(?:\n|$))[^\s"'\x60,;]+)`;
const SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/dg,
  new RegExp(String.raw`${START}(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{22,255})`, 'dg'),
  new RegExp(String.raw`${START}(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])`, 'dg'),
  new RegExp(String.raw`${START}xox[abposr]-[A-Za-z0-9-]{10,250}`, 'dg'),
  // SendGrid: either half can lack a digit, which the random-token rule below needs
  new RegExp(String.raw`${START}SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])`, 'dg'),
  new RegExp(String.raw`${START}sk-ant-[A-Za-z0-9_-]{20,250}`, 'dg'),
  new RegExp(String.raw`${START}sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,250}`, 'dg'),
  new RegExp(String.raw`${START}[rs]k_(?:live|test)_[A-Za-z0-9]{16,250}`, 'dg'),
  new RegExp(String.raw`${START}AIza[A-Za-z0-9_-]{35}`, 'dg'),
  new RegExp(String.raw`${START}npm_[A-Za-z0-9]{36}(?![A-Za-z0-9])`, 'dg'),
  new RegExp(String.raw`${START}eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}`, 'dg'),
  new RegExp(String.raw`${START}tskey-[a-z]+-[A-Za-z0-9-]{16,}`, 'dg'),
  new RegExp(String.raw`${START}hf_[A-Za-z0-9]{30,}`, 'dg'),
  new RegExp(String.raw`${START}glpat-[A-Za-z0-9_-]{20,}`, 'dg'),
  // more providers' prefixed tokens (formats as gitleaks' rules describe them)
  new RegExp(String.raw`${START}(?:shp(?:at|ss|ca|pa)_[a-fA-F0-9]{32}|do[opr]_v1_[a-f0-9]{64}|sbp_[a-f0-9]{40}|NRAK-[A-Z0-9]{27}|key-[a-f0-9]{32}|AGE-SECRET-KEY-1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58})(?![A-Za-z0-9])`, 'dgi'),
  // password hashes (bcrypt, crypt, htpasswd, argon2): crackable offline, so as bad as the password
  /(?<![\w$])\$(?:2[abxy]|apr1|1|5|6|y|argon2(?:id|i|d)?)\$[^\s:"'`]{8,}/dg,
  // curl -u user:password, --user user:password
  /(?<=(?:^|\s)(?:-u|--user)[ \t]+["']?[^\s:"']{1,64}:)(?<v>[^\s"']+)/dg,
  // a wallet's recovery words: 12 to 24 lower-case words after the label
  /\b(?:seed|recovery|mnemonic|backup|secret)[ \t]+(?:phrase|words)[^\n:=]{0,20}?(?:is|:|=)[ \t]*["']?(?<v>[a-z]{3,8}(?:[ \t]+[a-z]{3,8}){11,23})/dgi,
  /(?<=\baws[^\n]{0,60}?)(?<![A-Za-z0-9/+])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/dgi,
  new RegExp(String.raw`${START}Bearer[ \t]+(?<v>${NOT_A_VALUE}[A-Za-z0-9._~+/-]{20,}=*)`, 'dg'),
  new RegExp(String.raw`${START}Authorization["']?[ \t]*[:=][ \t]*["']?(?:Basic|Token)[ \t]+(?<v>${NOT_A_VALUE}[A-Za-z0-9._~+/-]+=*)`, 'dgi'),
  /\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s:@/]{1,200}:(?<v>(?!\[redacted)[^\s@/]+)(?=@)/dgi,
  new RegExp(String.raw`${START}${NAME}["']?[ \t]*[:=][ \t]*(?<v>${VALUE})`, 'dgi'),
  new RegExp(String.raw`${START}${NAME}[ \t]+(?:is|was):?[ \t]+(?:now[ \t]+)?(?<v>${QUOTED}|${NOT_A_VALUE}(?=[^\s"'\x60]*[^A-Za-z\s"'\x60.,;:!?])[^\s"'\x60,;]*[^\s"'\x60,;.:!?])`, 'dgi'),
];

export const DETECTORS = [
  ...SECRETS.map((re) => ['SECRET', 'secrets', re]),

  // contact
  // no length cap on the local part: a cap let a longer one hide the whole address, since the look-behind gives the
  // match no other place to start (and with it a run has one start, so the match stays linear)
  ['EMAIL', 'contact', R(String.raw`(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@(?:[\p{L}\p{N}-]+\.)+\p{L}{2,24}${E}`)],
  // the rest of what a local part may hold ("o'neil", "a$b"), and an address cut off after its host's name ("p.moss@collins.")
  ['EMAIL', 'contact', R(String.raw`(?<![^\s<>"(),:;|\[\]])[^\s<>"(),:;|\[\]@]+@(?:[\p{L}\p{N}-]+\.)+\p{L}{2,24}${E}`)],
  ['EMAIL', 'contact', R(String.raw`(?<![\p{L}\p{N}._%+/@-])[\p{L}\p{N}._%+-]{2,}@(?!(?:latest|next|beta|alpha|canary|main|master|v\d)\b)\p{L}[\p{L}\p{N}-]{2,62}(?<!-)(?=\.?(?:[\s,;|)>]|$))(?!\s*\n\s*\.\p{L})`, 'i')],
  // an address spelled out: "maria at egret-energy dot example", "maria[at]egret-energy[dot]law". Any ending; a plain
  // " at " needs a local part that is not an ordinary word ("look at example.com" is not an address)
  ['EMAIL', 'contact', R(String.raw`${B}(?<local>[\p{L}\p{N}._%+-]{1,64}(?:(?:[ \t]*(?:\[dot\]|\(dot\)|\{dot\}|<dot>)[ \t]*|[ \t]+dot[ \t]+)[\p{L}\p{N}_%+-]{1,64}){0,3})(?<at>\s*(?:\[at\]|\(at\)|\{at\}|<at>)\s*|\s+at\s+)(?:[\p{L}\p{N}-]+(?:\s*(?:\[dot\]|\(dot\)|\{dot\}|<dot>|\.)\s*|\s+dot\s+))+\p{L}{2,24}${E}`, 'i'),
    (m) => {
      if (!/^\s+at\s+$/i.test(m.groups.at)) return true; // [at], (at): written to hide an address
      const rest = m[0].slice(m.groups.local.length).replace(/^\s+at\s+/i, '');
      const tld = rest.match(/\p{L}+$/u)[0].toLowerCase();
      if (/\bdot\b/i.test(rest) || /[._\d]/.test(m.groups.local)) return true;
      // not "look at example.com" (the host is hidden all the same), but "maria at" and "write to sales at"
      const local = m.groups.local.toLowerCase();
      return (/[-\d]/.test(rest) || SPELLED_TLD.has(tld)) && (!WORD_LIST().has(local) || (isNamePart(local) && !NOT_LOCAL.has(local))
        || (!/^(?:me|us|him|her|them|it|you)$/.test(local) && /\b(?:write|e-?mail(?:ed)?|mail|contact|reach|message|reply|cc|send (?:it|this|them|that|these))(?:[ \t]+to)?[ \t]+$/i.test(m.input.slice(Math.max(0, m.index - 30), m.index))));
    }],
  ['PHONE', 'contact', R(String.raw`(?<![\p{L}\p{N}_+-])(?:\+?1[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}(?:\s*(?:x|ext\.?|extension)\s*\d{1,6})?(?![\p{L}\p{N}_-]|\.\d)`, 'i')],
  ['PHONE', 'contact', R(String.raw`(?<![\p{L}\p{N}_+])\+\d{1,3}(?:[\s.-]?\(?\d{1,5}\)?){2,6}(?![\p{L}\p{N}_])`), (m) => { const n = digits(m[0]).length; return n >= 8 && n <= 15; }],
  ['PHONE', 'contact', R(String.raw`(?:phone|tel|telephone|mobile|cell|fax|call|text|whatsapp|contact)\b[^\n\d+]{0,12}(?<v>\+?\(?\d(?:[\d \t().-]|${WRAP}){6,20}\d)`, 'i'), (m) => { const n = digits(m.groups.v).length; return n >= 7 && n <= 15; }],
  ['URL', 'contact', R(String.raw`\b(?:https?|ftp):\/\/[^\s<>"'\x60]+[^\s<>"'\x60.,;:!?)\]}]`, 'i')],
  ['URL', 'contact', R(String.raw`(?<![\p{L}\p{N}@./-])www\.[^\s<>"'\x60]+[^\s<>"'\x60.,;:!?)\]}]`, 'i')],
  ['DOMAIN', 'contact', R(String.raw`(?<![\p{L}\p{N}@._-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|org|net|edu|gov|mil|io|ai|co|us|biz|info|app|dev|tech|law|legal|llc|inc|consulting|finance|bank|me|uk|ca|de|fr|eu|au|in|cn|jp)(?![\p{L}\p{N}_-]|\.[a-z])`, 'i')],
  ['HANDLE', 'contact', R(String.raw`(?<![\p{L}\p{N}_.@])@[A-Za-z0-9_]{3,30}${E}`)],

  // government
  ['SSN', 'gov', R(String.raw`(?<![\p{L}\p{N}_.\/-])\d{3}([\s._\/-])\d{2}\1\d{4}(?![\p{L}\p{N}_\/-]|\.\d)`)],
  ['SSN', 'gov', R(String.raw`(?:ssn|social security(?:\s+(?:number|no\.?|#))?|itin|tin|taxpayer id(?:entification)?(?:\s+number)?)\b[^\n\d]{0,20}(?<v>\d{9})${E}`, 'i')],
  ['TAX_ID', 'gov', R(String.raw`(?<![\p{L}\p{N}_-])\d{2}-\d{7}(?![\p{L}\p{N}_-])`)],
  ['PASSPORT', 'gov', R(String.raw`passport\b[^\n]{0,25}?(?<v>[A-Z0-9]{6,9})${E}`, 'i'), (m) => /\d/.test(m.groups.v)],
  ['LICENSE', 'gov', R(String.raw`(?:driver'?s?\s+licen[cs]e|\bdl\b|licen[cs]e\s+(?:no\.?|number|#))[^\n]{0,20}?(?<v>[A-Z0-9][A-Z0-9-]{4,19})${E}`, 'i'), (m) => /\d/.test(m.groups.v)],

  // finance
  ['CARD', 'finance', R(String.raw`(?<![\p{L}\p{N}_])(?:\d[ -]?){12,18}\d(?![\p{L}\p{N}_])`), (m) => luhn(digits(m[0]))],
  ['IBAN', 'finance', R(String.raw`(?<![\p{L}\p{N}_])[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,4})?(?![\p{L}\p{N}_])`, 'i'), (m) => ibanOk(m[0])],
  ['ROUTING', 'finance', R(String.raw`(?:routing|aba|rtn|transit)\b[^\n\d]{0,25}(?<v>\d{9})${E}`, 'i')],
  ['ROUTING', 'finance', R(String.raw`(?<![\p{L}\p{N}_-])\d{9}(?![\p{L}\p{N}_-])`), (m) => abaOk(m[0]) && /^[0-3]|^(6[1-9]|7[0-2]|80)/.test(m[0])],
  ['ACCOUNT', 'finance', R(String.raw`(?:swift|bic)(?:\s*code)?\b[^\n]{0,12}?(?<v>[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}(?:[A-Z0-9]{3})?)${E}`, 'i')],
  ['CARD', 'finance', R(String.raw`(?:card|account|acct)[^\n]{0,30}?(?:ending|ends)\s+(?:in|with)\s+(?<v>\d{3,4})${E}`, 'i')],
  ['ACCOUNT', 'finance', R(String.raw`(?<![\p{L}\p{N}_])[A-Z]{4}(?:US|GB|DE|FR|CH|IT|ES|NL|BE|CA|AU|JP|CN|IN|SG|HK|AE|BR|MX|IE|LU|SE|NO|DK|FI|AT|PL|ZA|KR|NZ|PT|GR|TR|IL|SA|QA|KY|BM)[A-Z0-9]{2,6}(?![\p{L}\p{N}_])`), (m) => /\d/.test(m[0]) || m[0].length === 11],

  // records
  ['ACCOUNT', 'ids', R(String.raw`${B}${ID_LABEL}\s*(?:(?:no\.?|number|num|#|id)\s*)?(?:[:#.=-]\s*)?(?<v>(?=[A-Za-z0-9-]*\d)[A-Za-z0-9][A-Za-z0-9-]{2,29})${E}`, 'i'), (m) => (digits(m.groups.v).length >= 3 && !/\p{L}(?<!\b(?:no|num|number|id))\s+(?:19|20)\d\d$/iu.test(m[0])
    && !(/^\d{1,7}$/.test(m.groups.v) && /^\.\d\d(?!\d)/.test(m.input.slice(m.index + m[0].length, m.index + m[0].length + 4))))], // not "Staff 2024", nor an amount ("Claim: 1200.50")
  ['ID', 'ids', R(String.raw`(?<![\p{L}\p{N}_./-])(?=[A-Za-z0-9]*[A-Za-z])(?=(?:[A-Za-z]*\d){4})[A-Za-z0-9]{6,30}(?![\p{L}\p{N}_/-]|\.\d)`),
    (m) => !/^(?:FY|CY|Q[1-4]|H[12]|19|20)\d+$|^(?:19|20)\d\d(?:Q[1-4]|H[12]|M\d\d?)$|^Q[1-4](?:FY|CY)?\d{2,4}$|^\d+(?:st|nd|rd|th|s|k|m|bn|mm|kg|km|px|ms|gb|mb|tb)$/i.test(m[0]) && !/^[a-f0-9]{32,}$/i.test(m[0])],
  ['ID', 'ids', R(String.raw`(?<![\p{L}\p{N}_$€£¥.,/-])\d{9,}(?![\p{L}\p{N}_%/-]|[.,]\d)`)],
  // any number written in three or more groups with one kind of separator, spaces around it allowed: 4471.920.385,
  // 337 - 555 - 0142, 123~45~6789. Typed by its groups: 3-2-4 an SSN, 3-3-4 a phone, else an ID of 9 to 19 digits.
  ...[['SSN', 'gov', (g) => g.join() === '3,2,4'], ['PHONE', 'contact', (g) => g.join() === '3,3,4' || g.join() === '1,3,3,4'],
    ['ID', 'ids', (g) => !['3,2,4', '3,3,4', '1,3,3,4'].includes(g.join()) && g.reduce((a, b) => a + b) >= 9 && g.reduce((a, b) => a + b) <= 19]].map(([type, category, ok]) =>
    [type, category, R(String.raw`(?<![\p{L}\p{N}_.,])\d{1,6}(?:[ \t]{0,2}([.~_\/·|:-])[ \t]{0,2}\d{2,6})(?:[ \t]{0,2}\1[ \t]{0,2}\d{2,6}){1,4}(?![\p{L}\p{N}_]|[.,]\d)`),
      (m) => ok(m[0].split(/\D+/).filter(Boolean).map((x) => x.length))]),
  // the same long number written in groups: 4471-920-385, 4471 920 385, 4471_920_385 (9 to 19 digits)
  ['ID', 'ids', R(String.raw`(?<![\p{L}\p{N}_$€£¥.,\/-])\d{2,6}(?:([ _\/-])\d{2,6})(?:\1\d{2,6}){1,4}(?![\p{L}\p{N}_%\/-]|[.,]\d)`), (m) => { const n = digits(m[0]).length; return n >= 9 && n <= 19; }],
  // case and file numbers with a slash, after a label, and the rest of a list: "application no. 40593/04",
  // "nos. 31706/10 and 33088/10", "file nos. 2004/351 and 2004/352"
  ['ID', 'ids', R(String.raw`(?<=\b(?:nos?|numbers?|applications?|case|cases|file|files|docket|matter|ref|reference|claim)\.?\s[^\n]{0,48}?)(?<![\p{L}\p{N}/.-])\d{1,6}(?:[-–]\d{1,6})?\/\d{2,4}(?![\p{L}\p{N}/-])`, 'i')],

  // addresses and places
  ['ADDRESS', 'address', R(String.raw`${B}(?!\d+x\s)${HOUSE}(?![ \t]*\n\s*(?:${STREET})\b)\s+(?!\d+\s+(?!(?:${STREET})\b))(?:[NSEW]\.?\s+|(?:north|south|east|west)\s+)?(?:(?:${GOES_ON}[\p{L}\p{N}][\p{L}\p{N}'.-]*\s+){1,4}|(?!(?:dr|st|ct|sq|rd|ln|pl)\b))${TYPE}\.?${UNIT}(?:\s*,?\s*\p{L}[\p{L}.'-]+(?:[ \t]+\p{L}[\p{L}.'-]+){0,2}(?:,\s*|\s+)(?:${STATES})\b\.?\s+\d{5}(?:-\d{4})?)?`, 'i')],
  // the rest of the USPS street suffixes (Publication 28, appendix C1), written capitalized after capitalized words:
  // "740 Olson Summit, Apt. 461", "30376 Burke Curve"
  ['ADDRESS', 'address', R(String.raw`${B}${HOUSE}[ \t]+(?:\p{Lu}[\p{L}'.-]*[ \t]+){1,3}(?:${STREET_MORE})\b\.?${UNIT}`)],
  ['ADDRESS', 'address', R(String.raw`${B}(?:p\.?\s?o\.?\s?box|post office box)\s+\d{1,7}${E}`, 'i')],
  ['ADDRESS', 'address', R(String.raw`${W}(?:[\p{Lu}][\p{L}.'-]+\s){0,2}[\p{Lu}][\p{L}.'-]+,\s*(?:${STATES})\.?\s+\d{5}(?:-\d{4})?${E}`)],
  ['ADDRESS', 'address', R(String.raw`(?<=\b(?:${STATES}|${STATE_NAMES}),?\s{1,3})\d{5}(?:-\d{4})?${E}`)],
  ['PLACE', 'address', R(String.raw`${W}(?!(?:A|An|And|Any|Another|At|By|Each|Every|For|From|If|In|Its|Local|My|No|Of|On|Or|Our|Said|That|The|This|To|Under|When|Where|Within|Your)\b)(?:[\p{Lu}][\p{L}'.-]+[ \t]+){1,3}(?:County|Parish|Borough|Township)\b`)],

  // network
  // internal host names: they map a firm's network for whoever reads them
  ['DOMAIN', 'network', R(String.raw`(?<![\p{L}\p{N}@._-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:internal|corp|local|lan|intranet|intra|private|home\.arpa)(?![\p{L}\p{N}_-]|\.[a-z])`, 'i')],
  ['IP', 'network', R(String.raw`(?<![\p{L}\p{N}_.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\p{L}\p{N}_]|\.\d)`)],
  ['IP', 'network', R(String.raw`(?<![\p{L}\p{N}_:])(?:[0-9a-f]{0,4}:){2,8}[0-9a-f]{0,4}(?![\p{L}\p{N}_:])`, 'i'),
    (m) => /::|[a-f]/i.test(m[0]) && (m[0].match(/:/g) || []).length >= 2 && /[0-9a-f]{3}/i.test(m[0])],
  ['MAC', 'network', R(String.raw`(?<![\p{L}\p{N}_:-])(?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}(?![\p{L}\p{N}_:-])`)],

  // dates
  ['DOB', 'dob', R(String.raw`(?:born(?:\s+on)?|d\.?o\.?b\.?|date\s+of\s+birth|birth\s?date|birthday)\b(?:\W|\bis\b|\bwas\b|\bof\b){0,60}(?<v>${DATE}|\d{1,2}(?:st|nd|rd|th)?\s+${MONTH},?\s+['’]?\d{2}(?!\d)|${MONTH}\s+\d{1,2}(?:st|nd|rd|th)?,?\s+['’]?\d{2}(?!\d))`, 'i')],
  ['DATE', 'dates', R(String.raw`${B}${DATE}${E}`, 'i')],
  ['AGE', 'quasi', R(String.raw`(?:\b(?:age[sd]?|aged)\s*:?\s*(?<v>\d{1,3})\b|${B}(?<w>\d{1,3})[- ]years?[- ]old\b)`, 'i')],
];

// Card-shaped numbers whatever their checksum (a typo'd or test card is still somebody's card number on the page)
DETECTORS.push(
  ['CARD', 'finance', R(String.raw`(?<![\p{L}\p{N}_-])(?:\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{4}(?:[ -]\d{3})?|\d{4}[ -]\d{6}[ -]\d{5})(?![\p{L}\p{N}_-])`)],
  ['CARD', 'finance', R(String.raw`(?:card|visa|mastercard|master card|amex|american express|discover|debit|credit)\b[^\n\d]{0,30}(?<v>(?:\d[ -]?){12,18}\d)${E}`, 'i')],
  // a code that opens something: "892761 to unlock the booth"
  ['SECRET', 'secrets', R(String.raw`(?<![\p{L}\p{N}_$€£.,/-])(?!(?:19|20)\d\d\b)\d{4,8}(?=\s+(?:to|will|should)\s+(?:unlock|disarm|get\s+in)\b)`, 'i')],
  // a password shown in a sentence about passwords: all four kinds of character in one word
  ['SECRET', 'secrets', R(String.raw`\b(?:pass(?:word|phrase|code)|pwd)s?\b[^\n]{0,160}?(?<![^\s"'\x60(])(?<v>(?=[^\s"'\x60]{0,40}[a-z])(?=[^\s"'\x60]{0,40}[A-Z])(?=[^\s"'\x60]{0,40}\d)(?=[^\s"'\x60]{0,40}[@#$%^&*!?])(?!https?:)[^\s"'\x60]{8,64})`, 'i')],
  // a long random-looking token: upper and lower case and digits mixed, 24 or more characters
  ['SECRET', 'secrets', R(String.raw`(?<![\p{L}\p{N}_-])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{24,}(?![\p{L}\p{N}_-])`),
    (m) => { const s = m[0]; const kinds = new Set(s); return kinds.size >= 14 && !/^[A-Z][a-z]+(?:[A-Z][a-z]+)+\d*$/.test(s); }],
  ['ADDRESS', 'address', R(String.raw`${B}\d{1,6}\s+[NSEW]\.?\s+\d{1,5}\s+[NSEW]\.?(?:\s+[A-Z]?\d{1,5}[A-Z]?)?${E}`)],
  ['ADDRESS', 'address', R(String.raw`${B}${HOUSE}\s+(?:[\p{L}][\p{L}'.-]*\s+){1,3}(?:av|ests|estates|gdns|gardens|hts|heights|mnr|manor|vlg|village|pt|pass|spur|stra(?:ss|ß)e|platz|weg)\b\.?${UNIT}`, 'i')],
  // Latitude: 35.8823, Longitude: -85.7076 · lat 35.88 lng -85.70 · latlng: -24.5792 175.8312
  ['COORD', 'address', R(String.raw`${B}lat(?:itude)?\b[\s:=*|"']{0,6}-?\d{1,3}(?:\.\d+)?°?\s*[NS]?[\s,;|/*"']{1,8}(?:and\s+)?lon(?:g(?:itude)?)?\b[\s:=*|"']{0,6}-?\d{1,3}(?:\.\d+)?(?:°?\s*[EW]${E})?`, 'i')],
  ['COORD', 'address', R(String.raw`(?:lat[_ /-]?(?:lng|long?)|lat(?:itude)?|lng|long(?:itude)?|coord(?:inate)?s?|gps)\b[\s:=*|"'(]{1,8}(?<v>-?\d{1,3}\.\d{2,}°?(?:[\s,;/]{1,3}-?\d{1,3}\.\d{2,}°?)?)`, 'i')],
  // a street name written as one word, as in Germany, the Netherlands and Scandinavia: 5 Suzesteeg, Hauptstraße 12
  ['ADDRESS', 'address', R(String.raw`${B}\d{1,5}(?:\/\d{1,4})?[A-Za-z]?[ \t]+${JOINED_STREET}${UNIT}`)],
  ['ADDRESS', 'address', R(String.raw`${W}${JOINED_STREET}[ \t]+\d{1,5}(?:\/\d{1,4})?[a-z]?${E}`)],
  // an address line of its own that ends in a direction: "115 Running W"
  ['ADDRESS', 'address', R(String.raw`(?<=(?:^|\n)[ \t>]*)\d{1,6}[ \t]+(?:\p{Lu}\p{Ll}[\p{L}'.-]*[ \t]+){1,3}(?:[NSEW]|NE|NW|SE|SW)\.?(?=[ \t]*,?[ \t]*(?:\n|$))`)],
  ['COORD', 'address', R(String.raw`(?<![\p{N}.])-?\d{1,3}\.\d{3,}°?\s*[NS]?\s*,\s*-?\d{1,3}\.\d{3,}°?\s*[EW]?(?![\p{N}])`)],
);

// Fields: a label that says what the value after it is. Each becomes two rules: a "Label: value" line (also with
// Markdown bold, in a table cell, or with the value on the next line), and the label in a sentence ("the license plate
// 942 KF 81", "a CVV of 684"). The value's shape depends on the field: a name, a number, a token or the rest of the line.
// a firm's word may hold a number (Sector7, B2B Freight), but it is no code or clause: MM-WEST-2025, C.3.1
const FIRM_WORD = String.raw`(?:\p{Lu}\p{L}*\p{N}{1,3}\p{L}*(?![\p{L}\p{N}.-])|\p{Lu}[\p{L}'’.-]*(?!\p{N}))`;
const FIELD_VALUE = {
  token: String.raw`[^\s"'\x60|*,;]{3,}[^\s"'\x60|*,;.:)]`,
  num: String.raw`(?=[A-Za-z0-9-]*\d)[A-Za-z0-9][A-Za-z0-9-]{1,30}(?:(?:[ \t]|(?<=\d{4}[ -]\d{4})\n(?=\d{4}(?![\p{L}\p{N}])))(?=[A-Za-z0-9-]*\d)[A-Za-z0-9-]{1,12}){0,3}`,
  digits: String.raw`\d{3,12}`,
  name: String.raw`[\p{Lu}][\p{L}'’.-]*(?:(?:[ \t]+(?:de|del|da|van|von|der|la|le|bin|al))*[ \t]+[\p{Lu}][\p{L}'’.-]*)*`,
  firm: String.raw`${FIRM_WORD}(?:(?:[ \t]+(?:de|del|da|van|von|der|la|le|bin|al))*[ \t]+${FIRM_WORD})*`,
  plate: String.raw`(?=[A-Z0-9 -]{0,10}\d)[A-Z0-9]{1,4}(?:[ -][A-Z0-9]{1,4}){0,2}`,
  zip: String.raw`\d{5}(?:-\d{4})?|[A-Z]\d[A-Z] ?\d[A-Z]\d|[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}`,
  cookie: String.raw`[\w.-]+=[^;\s]+(?:;\s*(?:Path|Domain|Expires|Max-Age|HttpOnly|Secure|SameSite)(?:=[^;\n]*?(?=;|\.\s|\.$|\s(?:will|to|for|and|is)\s|\x60|$))?)*`,
  address: String.raw`\d{1,6}[A-Za-z]?\s+[\p{L}\p{N}][^\n,;|()"“”]{1,40}?(?=[,;|()"“”]|\.\s|\.$|\s(?:in|on|for|and|is|was|will|to|at)\s|\n|$)`,
};
const FIELDS = [
  ['PERSON', 'names', 'name', String.raw`(?:full |legal |first |given |middle |last |family |sur|maiden |nick|preferred |display )?name|surname|recipient(?: name)?|sender|taxpayer(?: name)?|consignee|shipper|beneficiary(?: name)?|account (?:holder|name)|cardholder(?: name)?|applicant|borrower|guarantor|insured(?: name)?|policyholder|patient(?: name)?|employee(?: name)?|customer(?: name)?|filer|signatory|witness|spouse|tenant|landlord|attendee|participant|contact(?: person)?|emergency contact|next of kin|by and between|dear`],
  ['ORG', 'orgs', 'firm', String.raw`company(?: name)?|employer(?: name)?|organi[sz]ation(?: name)?|business(?: name)?|firm|client(?: name)?|vendor(?: name)?|supplier|bank(?: name)?|institution|issuer|payee|merchant|school|university|insurer|insurance (?:company|provider|carrier)|carrier|lender|agency`],
  ['ADDRESS', 'address', 'line', String.raw`(?:street |mailing |billing |shipping |home |work |business |residential |postal |physical |property |office )?address|residence|street|address line \d`],
  ['ADDRESS', 'address', 'address', String.raw`(?:street |mailing |billing |shipping |home |work |property )?address(?:es)?(?: (?:is|was|of|at|for this transaction is))?|resides? at|lives? at|located at|located on`],
  ['PLACE', 'address', 'line', String.raw`city|town|county|parish|place of birth|birthplace|hometown`],
  ['ADDRESS', 'address', 'zip', String.raw`zip(?: ?code)?|post ?code|postal code`],
  ['HANDLE', 'contact', 'token', String.raw`user ?name|user ?id|login(?: id| name)?|handle|screen ?name|account name|gamertag|alias`],
  ['SECRET', 'secrets', 'token', String.raw`password|passwd|passphrase|pass ?code|pwd|secret|api ?key|api key value|key value|access key|secret key|private key|token|access token|auth token|bearer token|session (?:id|token|key)|otp|one[- ]time (?:code|password)|recovery code|security answer|mother'?s maiden name`],
  ['SECRET', 'secrets', 'digits', String.raw`pin(?: code| number)?|puk(?: code)?|cvv2?|cvc2?|csc|cid|card security code|security code|verification code|card verification (?:value|code)`],
  ['SECRET', 'secrets', 'cookie', String.raw`(?:http )?cookie`],
  ['ID', 'ids', 'num', String.raw`(?:health plan )?beneficiary (?:number|no\.?|id)|member (?:number|no\.?|id)|subscriber (?:number|no\.?|id)|group (?:number|no\.?)|policy (?:number|no\.?)|claim (?:number|no\.?)|case (?:number|no\.?)|medical record(?: number)?|mrn|patient id|student id|employee id|customer id|client id|account(?: number| no\.?)?|acct|reference(?: number| no\.?)?|biometric(?: identifier| id)?|device (?:id|identifier)|imei|udid|serial(?: number| no\.?)?|vin|vehicle (?:id|identifier)|certificate(?: number| no\.?)|license(?: number| no\.?)|licence(?: number| no\.?)|permit(?: number| no\.?)|badge(?: number| no\.?)|national id|id number|identification number|unique id|tracking (?:number|no\.?)|invoice (?:number|no\.?)|order (?:number|no\.?)|transaction id|confirmation (?:number|code)`],
  ['ID', 'ids', 'plate', String.raw`license plate(?: number)?|licence plate(?: number)?|plate(?: number)?|registration plate|tag number`],
];
// Capitalized words that begin sentences and headings, never a name or an organization on their own
const CAPWORDS = new Set(`a an the this that these those our your his her their its my we i you he she it they if not no yes all any each
  every some none other both either neither one two three first last next new old please thank thanks dear note notes see id na n/a
  total summary overview introduction conclusion background purpose scope objective objectives method methods methodology results
  findings recommendation recommendations analysis discussion appendix table figure section page date time name value details
  information data report statement policy account number type status level amount description comments remarks other none`.split(/\s+/));
const HEADING = new Set(`act acts agent agents agreement applicant applicants administration affiliate annex appendices appendix article
  articles bank board borrower branch buyer category certificate client clients committee company contract contractor
  corporation council court courts customer department director division document employee employer exhibit form full fund
  general government group guarantor health human hr human resources insurance insured international invoice issuer it judge law legal
  lender lessee lessor licensee licensor management manager marketing member member's ministry national office officer operations order
  organization parent part parties party plan police president product products program project purchaser recipient region regional
  representative respondent sales schedule secretary seller sender service services shareholder shipper signature state states
  subject subsidiary supplier support system systems team tenant terms the title trustee unit us usa user vendor`.split(/\s+/));
// Lowercase words that follow "password" or "user name" in a sentence without being one
const SPELLED_TLD = new Set('com org net edu gov io ai co us biz info me uk ca'.split(' ')); // a plain "x at y.tld" counts for these
const NOT_LOCAL = new Set('look see read work register book more page sales price sale long'.split(' ')); // names too, but "look at example.com"
const COMMON = new Set(`is was for the and or to of in on at by with from as be been being are were will would should could can may
  must used use using reset field fields policy policies change changes changed update updated expired expires required requirement
  requirements protected protection manager management recovery hint hints provided below above associated entered enter your their his
  her its our my this that these those which who whom whose process successful successfully various configuration settings access
  login account accounts user users data information details record records file files system systems secure security strength
  strong weak length characters character format new old same different valid invalid correct incorrect verification authentication`.split(/\s+/));
// Words of forms and headings after a label's word, and those a letter greets: Company Address, Business Expenses, Dear Investors
const PAPER = new Set(`address addresses analyst attestation budget call calls charges communication communications complaint contact contacts correction
  correspondence cover demographics deposit deposits details development diploma email end engagement expenses expense feedback grade graduates grantee grantor
  guide hiring identifier income job limit limits line lines log logo meeting partner partners payment payments phone portal pricing profile profiles
  prosecutor relations request requests review routing settings signature signatures snapshot students teachers title transfer volunteers whereof
  monday tuesday wednesday thursday friday saturday sunday colleague colleagues customers clients everybody everyone folks friend friends gentlemen investor
  investors ladies madam members neighbors neighbours parents readers recruiter residents shareholders sir staff stockholders subscriber tenants users valued`.split(/\s+/));
/** What people say, not who they are: a chat's "Patient: Sure, doctor". */
export const isAnswer = (v) => /^(?:yes|yeah|yep|no|nope|sure|ok|okay|right|fine|good|great|correct|exactly|absolutely|maybe|perhaps|hmm+|well|oh|ah|agreed|thanks|thank you|hi|hello|hey|sorry|please|certainly|definitely|probably|nothing|none|not (?:really|yet|sure)|i|we|it|that|this|what|when|where|why|how|who)$/i.test(v.trim().replace(/[.!?]+$/, ''));
/** Whether a value names someone: not when every word is one of forms and headings (Contact Information, Valued Customer). */
export const namesOne = (v) => v.toLowerCase().split(/[^\p{L}\p{N}'’]+/u).filter(Boolean).some((w) => !PAPER.has(w) && !isHeadingWord(w));
// after a person's label in a sentence at least one word must be a name or no ordinary word: patient Maria, not Employee Wage Deposit
export const maybePerson = (v) => v.toLowerCase().split(/[^\p{L}'’]+/u).some((w) => w && !PAPER.has(w) && !isHeadingWord(w) && (isNamePart(w) || !isOrdinaryWord(w)));
// after a firm's label likewise, but where the label has a capital of its own it may be a phrase: Business Center, School Bus.
// Neither a clause's letter (C.3.1) nor the end of the name before it (Egret Bank, N.A.) is a firm
const ofFirm = (label) => (v) => namesOne(v) && /[\p{L}\p{N}]{2}/u.test(v) && !/^(?:N\.A|Inc|L\.?L\.?[CP]|Ltd|Corp|P\.?L\.?C)\b/.test(v)
  && (!/^\p{Lu}[^:=]*$/u.test(label) || /\s{3}$/.test(label) || isCompany(v) || v.toLowerCase().split(/[^\p{L}'’]+/u).some((w) => w && !isOrdinaryWord(w)));
/** A word of headings, forms and contracts, never a name on its own: a find made only of these is not shown for review. */
export const isHeadingWord = (w) => HEADING.has(w) || CAPWORDS.has(w);
const realName = (v) => v.split(/\s+/).some((w) => !CAPWORDS.has(w.toLowerCase().replace(/[.'’-]+$/, '')) && !/^(?:[A-Z]{2,4}|[A-Z]{1,2}\d{1,4})$/.test(w)); // nor a code: ROI, Q1, FY25

/** What stands in a field that holds nothing: N/A, not provided, [name]. */
export const isBlank = (v) => /^(?:|n\/?a|none|null|nil|unknown|tb[acd](?:[ -]?\d+)?|yes|no|yes\/no|true|false|value|details?|information|pending|missing|various|on file|same(?: as above)?|see (?:above|below)|not (?:applicable|available|provided|listed|specified|given|known|stated)|to be (?:provided|determined|confirmed|announced|assigned)|[-—–]+|\[.*\]|<.*>|\{.*\})$/i.test(v.trim());

const ci = (src) => src.replace(/\\.|\[[^\]]*\]|[a-z]/g, (c) => (/^[a-z]$/.test(c) ? `[${c}${c.toUpperCase()}]` : c));
// Defined terms, as contracts and court papers introduce a party: Cocodrie Holdings LLC (the "Borrower"), Maria Moss
// (“the applicant”), Egret Energy, a Delaware corporation (the "Company"). The role says the words before it are a name.
const PERSON_ROLE = 'applicant|claimant|plaintiff|defendant|petitioner|respondent|appellant|appellee|employee|executive|consultant|decedent|testator|patient|insured|grantor|grantee|affiant|deponent|witness';
const FIRM_ROLE = 'company|corporation|partnership|firm|fund|bank|lender|borrower|guarantor|client|customer|vendor|supplier|contractor|subcontractor|service provider|provider|seller|buyer|purchaser|tenant|landlord|lessee|lessor|licensee|licensor|employer|issuer|trustee|insurer|agent|broker|distributor|manufacturer|franchisee|franchisor|sponsor|investor|holder|disclosing party|receiving party|parent|subsidiary|taxpayer|assignor|assignee|manager|advis[eo]r|party [ab12]';
/** A role alone is nobody's name: the applicant, Customer, a user. */
export const isRole = (t) => new RegExp(`^(?:the |an? |our |your )?(?:${PERSON_ROLE}|${FIRM_ROLE}|user|candidate|shareholder|stockholder|member)(?:['’]?s|s['’])?$`, 'i').test(t.trim());
const PARTY = String.raw`(?<v>\p{Lu}[\p{L}\p{N}'’.&-]*(?:,?[ \t]+(?:\p{Lu}[\p{L}\p{N}'’.&-]*|&|and|of|de|la|van|von|der)){0,7}[\p{L}\p{N}.])`;
const NOT_PARTY = /^(?:the\s+)?(?:(?:agreement|contract|act|convention|board|committee|court|government|state|federal|republic|kingdom|commission)\b|.*\b(?:agreement|act|government|commission|convention|plan|date|services?|department)$)/i;
// not a place, a heading or one ordinary word (Regional, Mortgage)
const isParty = (m) => {
  const v = m.groups.v, ws = v.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
  return !NOT_PARTY.test(v) && !PLACE_NAME.test(v) && realName(v) && !ws.every((w) => isHeadingWord(w)) && !(ws.length === 1 && WORD_LIST().has(ws[0]));
};
let wordList = null;
const WORD_LIST = () => (wordList ??= new Set([...CORE_WORDS.split(' '), ...COMMON_WORDS.split(' ')]));
const PLACE_NAME = new RegExp(`^(?:the )?(?:(?:state|province|city|county|commonwealth|kingdom|republic) of .*|${STATE_NAMES}|england(?: and wales)?|wales|scotland|ireland|northern ireland|united (?:states(?: of america)?|kingdom)|(?:(?:north|south|central|latin|east|west) )?(?:america|europe|asia|africa)|canada|ontario|quebec|alberta|british columbia|australia|germany|france|spain|italy|india|china|japan|singapore|hong kong|netherlands|switzerland|luxembourg|bermuda|cayman islands)$`, 'i');
/** Whether a text is the name of a state or country. */
export const isPlace = (v) => PLACE_NAME.test(v.trim());
for (const [type, category, roles] of [['PERSON', 'names', PERSON_ROLE], ['ORG', 'orgs', FIRM_ROLE]]) {
  const term = String.raw`\((?:hereinafter[ \t]+)?(?:referred to as[ \t]+)?(?:the[ \t]+)?["“'‘](?:[Tt]he[ \t]+)?(?:${ci(roles)})["”'’]`;
  DETECTORS.push([type, category, R(String.raw`${W}${PARTY},?[ \t]*(?=${term})`), isParty],
    [type, category, R(String.raw`${W}${PARTY},[ \t]+(?=an?[ \t](?:[\p{L}.-]+[ \t]){0,5}(?:corporation|company|partnership|firm|bank|trust|association|cooperative|individual|resident|citizen|national|entity|subsidiary|LLC|L\.L\.C|limited)\b[^()\n]{0,200}${term})`), isParty]);
}
DETECTORS.push(['PERSON', 'names', R(String.raw`\b(?:[Gg]oes by|[Nn]icknamed|[Pp]refers to be called|[Cc]all me)[ \t]+["“'‘]?(?<v>\p{Lu}\p{Ll}+)${E}`)]);

for (const [type, category, kind, label] of FIELDS) {
  const v = kind === 'line' ? String.raw`(?![\s\[(<{])[^\n|*]*[\p{L}\p{N}][^\n|*\p{L}\p{N}]*?(?<![ \t])` : `(?:${FIELD_VALUE[kind]})`;
  // a name's value must be capitalized, so its label is made case-insensitive by hand and the regex isn't
  const named = kind === 'name' || kind === 'firm';
  const L = named ? ci(label) : label;
  const flags = named ? '' : 'i';
  const filled = (m) => (!named || (realName(m.groups.v) && !isAnswer(m.groups.v))) && !isBlank(m.groups.v);
  // Label: value · **Label:** value · Label:\nvalue
  DETECTORS.push([type, category, R(String.raw`(?:^|\n)[ \t>*_#-]*(?:${L})(?:[ \t]+[\p{L}'’-]+){0,4}?[*_ \t]*(?:[:=][*_ \t]*(?:\n[ \t>*_-]*)?|\n[ \t>*_-]+)(?<v>${v})(?=[ \t]*(?:[*_]+[ \t]*)?(?:\n|$|[,;]\s|\|))`, flags), filled]);
  // in a sentence: "the user name maria.perez", "with a CVV of 684", "license plate 942 KF 81"
  const prose = named ? ci(label.replace(/(?:^|\|)(?:first|last|dear)(?=\||$)/g, '').replace(/^\||\|$/g, '')) : label;
  // a token in a sentence must look like a value, not a word: a digit, a symbol, mixed case, or . _ - inside it
  const valueLike = (m) => /[\d\W_]|[a-z][A-Z]|^[A-Z][a-z]+[A-Z]/.test(m.groups.v);
  // nor is a plain word on the line below, or another label: a heading "Username  Password" over "maria  Payroll"
  const tokenAfter = (m) => valueLike(m) || !(COMMON.has(m.groups.v.toLowerCase()) || /\n/.test(m[0]) || fieldOf(m.groups.v));
  // "the password used for this test was F9$gKp2LmWx!5": the label, a few words, then is / was / : and the value
  if (kind === 'token' || kind === 'digits') DETECTORS.push([type, category, R(String.raw`${B}(?:${prose})\b[^\n.]{0,${kind === 'digits' ? 90 : 40}}?\b(?:is|was|are|were|reads|:|=)\s+[*"'\x60]?(?<v>${FIELD_VALUE[kind]})`, flags),
    kind === 'token' ? (m) => valueLike(m) || !COMMON.has(m.groups.v.toLowerCase()) : undefined]);
  if (kind !== 'line') DETECTORS.push([type, category, R(String.raw`${B}(?:${prose})(?:\s+(?:is|was|of|for|this|that|the|card|account|number|no\.?|code|value|#|id|used|being|to|=|:)){0,6}(?:[\s:=,*"'\x60]|\bto\b|\bas\b){1,6}(?<v>${FIELD_VALUE[kind]})`, flags),
    named ? (m) => realName(m.groups.v) && (type === 'PERSON' ? maybePerson : ofFirm(m[0].slice(0, -m.groups.v.length)))(m.groups.v) : kind === 'token' ? (m) => tokenAfter(m) && !(/^(?:handle|alias|login)\s+\p{Ll}+$/u.test(m[0]) && WORD_LIST().has(m.groups.v)) : undefined]); // third parties handle customer data
}

/** Every pattern match in a fold: { start, end, type, category, source } with original offsets. */
export function detectPatterns(f, on, spanOf) {
  const out = [];
  for (const [type, category, re, check] of DETECTORS) {
    if (!on[category]) continue;
    re.lastIndex = 0;
    for (const m of f.folded.matchAll(re)) {
      if (check && !check(m)) continue;
      const g = m.indices.groups?.v ?? m.indices.groups?.w ?? m.indices[0];
      if (!g || g[1] <= g[0]) continue;
      const [start, end] = spanOf(f, g[0], g[1]);
      out.push({ start, end, type, category, source: 'pattern' });
    }
  }
  return out;
}

// Column headers and keys (structure.js): a field's label, written as a header, a JSON key or an XML tag, names the
// type of every value under it. A few fields with shape rules of their own above are listed here too.
const PROFESSIONS = `lawyer|attorney|solicitor|barrister|counsel|paralegal|judge|magistrate|arbitrator|mediator|notary|clerk|accountant|auditor|bookkeeper|doctor|physician|surgeon|dentist|nurse|therapist|psychologist
  |counsell?or|social worker|teacher|tutor|coach|trainer|instructor|driver|investigator|inspector|examiner|adjuster|interviewer|caller|planner|engineer|developer|designer|technician|salesperson|sales rep|account executive`.replace(/\n\s*/g, '');
const JOBS = `${PROFESSIONS}|manager|supervisor|assignee|author|editor|owner|reviewer|approver|partner|director|guardian`;
const DONE_BY = '(?:assigned|reported|referred) to|(?:prepared|reviewed|approved|submitted|written|signed|requested|created|updated|completed|witnessed|reported|ordered|issued|checked|audited|examined|edited|drafted|referred) by';
// people and firms by what they are to the matter: as headings only, since many are also what stands in a cell (Relationship | Child)
const PEOPLE = `(?:primary |main |key |billing |site |client |customer |vendor |legal |account |alternate |secondary )contact(?: person)?|contacts|points? of contact|poc|dependen[dt]s?|child(?:ren)?|heirs?|executors?|executrix|nominees?|officers?
  |shareholders?|stockholders?|members?|students?|pupils?|residents?|occupants?|guests?|visitors?|passengers?|donors?|volunteers?|candidates?|interviewees?|invitees?|persons?|people|individuals?|names
  |relationship (?:manager|lead|officer)|(?:sales )?rep(?:resentative)?|(?:staff|team|board) members?|staff|(?:project |engagement |team |group |tech |practice )?lead(?:er)?|responsible(?: (?:person|party|attorney|partner|lawyer))?
  |(?:referring|attending|treating|primary care|ordering) (?:physician|doctor|provider)|pcp|co ?(?:borrower|applicant|signer|owner|insured|tenant)|husband|wife|mother|father|(?:parent|guardian)|son|daughter|brother|sister
  |signers?|settlor|principal|assigned|owners|agents?|sponsor`.replace(/\n\s*/g, '');
const FIRMS = `part(?:y|ies)|(?:legal |business |billing )?entit(?:y|ies)|(?:portfolio|parent|holding|target|operating|group|management|title|insurance) compan(?:y|ies)|affiliates?|competitors?|investors?|holders?|acquirers?|contractors|subcontractors|partners|brokers|banks|lenders|carriers|brand|agencies|(?:project|code|deal|matter|engagement|campaign) name`;
const JOB_LABEL = new RegExp(`(?:^|[ /])(?:(?:${JOBS})(?: name| (?:for|of) [^:]*)?|${DONE_BY})$`, 'i');
/** The type of a label's value, if it is a person or a firm: "Patient", "Attorney for the plaintiff", "Reviewed by", "Bill to". */
export const namedBy = (label) => {
  const l = fieldOf(label);
  return l?.type === 'PERSON' || (l?.type === 'ORG' && l.by !== 'loose') ? l.type : JOB_LABEL.test(label.trim()) ? 'PERSON' : null;
};
const HEADERS = [
  ...FIELDS.map(([type, category, , label]) => [type, category, label]),
  ['PERSON', 'names', String.raw`employees|patients|tenants|landlords|participants|attendees|beneficiaries|borrowers|guarantors|applicants|recipients|witnesses|signatories|plaintiffs|defendants|claimants|policy ?holders?|account ?holders?|card ?holders?|payers?|payors?|debtors?|trustees?`],
  ['ORG', 'orgs', String.raw`clients|customers|vendors|suppliers|companies|employers|law firm|creditors?|counter ?part(?:y|ies)|opposing part(?:y|ies)|paid (?:to|by)|pay to(?: the order of)?|received from|sold to|ship(?:ped)? to|bill(?:ed)? to|invoiced? to|remit to|payees|merchants`],
  ['ID', 'ids', String.raw`(?:client|customer|vendor|supplier|employee|emp|staff|student|patient|member|policy|claim|case|docket|file|matter|invoice|order|purchase order|po|ref|contract|loan|booking|ticket|project|job|personnel|payroll|registration|parcel|asset|shipment|receipt|check|cheque|transaction|confirmation|application|applicant|subscriber|chart|npi|dea) ?(?:number|num|no|id|code|identifier)|ids?(?: (?:number|no))?|identifier|uid`],
  ['DOB', 'dob', String.raw`date of birth|dob|birth ?date|birthday|born`],
  ['EMAIL', 'contact', String.raw`(?:work |home |personal |business |contact |primary |secondary |billing )?e[ -]?mails?(?: address(?:es)?| id)?`],
  ['PHONE', 'contact', String.raw`(?:(?:work|home|cell|mobile|office|business|contact|daytime|evening|primary|secondary|alternate|main|direct|emergency) )?(?:phone|telephone|tel|mobile|cell|fax)(?: ?(?:number|no\.?))?|contact (?:number|no\.?)|direct (?:line|dial)`],
  ['SSN', 'gov', String.raw`ssn?(?: number| no\.?)|ssn|social security(?: number| no\.?)?|sin|tax ?id(?: number| no\.?)?|f?ein(?: number| no\.?)?|i?tin(?: number| no\.?)?|vat (?:number|no\.?|id)|national insurance(?: number)?|nin`],
  ['PASSPORT', 'gov', String.raw`passport(?: number| no\.?)?`],
  ['LICENSE', 'gov', String.raw`driver'?s? licen[cs]e(?: number| no\.?)?|dl(?: number)?`],
  ['ACCOUNT', 'finance', String.raw`swift(?: ?bic)?(?: code)?|bic(?: code)?|iban|bban|(?:routing|aba|transit)(?: ?(?:number|no))?|a\/c(?: ?(?:number|no))?|sort code|bank account(?: number)?|card(?: number)?|credit card(?: number)?|debit card(?: number)?|cc number`],
  ['IP', 'network', String.raw`ip(?: address)?|ipv4|ipv6|mac(?: address)?`],
  ['URL', 'contact', String.raw`url|website|web ?site|homepage|profile(?: url| link)?|linkedin`],
  ['DATE', 'dates', String.raw`date|dates|timestamp|date time|datetime|created|updated|start date|end date|hire date`],
];
// a header that is a label exactly ("Employee ID") is that field, before one that only starts with a label ("Employee")
const HEADER_RES = [
  ['ID', 'ids', /^(?:account|acct|reference|ref|serial|certificate|licen[cs]e|permit|badge|policy|claim|case|docket|file|matter|po|ids?)$/i, 'bare'], // may head words too: a ledger's accounts
  ...HEADERS.map(([type, category, label]) => [type, category, new RegExp(String.raw`^(?:${label})${/^(?:ID|ACCOUNT)$/.test(type) ? '(?: (?:id|identifier|number|no|code))?' : /^(?:PERSON|ORG)$/.test(type) ? '(?: name)?' : ''}$`, 'iu')]),
  // people by their job, as a column's whole header: Lawyer, Approved by; not Manager approval. A department may stand under Owner, not under Lawyer
  ['PERSON', 'names', new RegExp(`^(?:first|last|middle|(?:lead |assigned |responsible |line |account |project |case )?(?:${PROFESSIONS})s?(?: name)?)$`, 'i'), 'person'],
  ['PERSON', 'names', new RegExp(`^(?:(?:lead |assigned |responsible |line |account |project |case )?(?:${JOBS})s?|${DONE_BY}|${PEOPLE})(?: name)?$`, 'i'), 'job'],
  ['ORG', 'orgs', new RegExp(`^(?:${FIRMS})(?: name)?$`, 'i'), 'job'],
  ['PERSON', 'names', new RegExp(`^(?:${PERSON_ROLE})$`, 'i')],
  ['ORG', 'orgs', new RegExp(`^(?:${FIRM_ROLE})$`, 'i')],
  ...HEADERS.map(([type, category, label]) => [type, category, new RegExp(String.raw`^(?:${label})(?:\s+(?:of\s+)?[\p{L}]+){0,3}$`, 'iu'), 'loose']),
];

const BESIDE = /^(?:matter|title|role|position|relationship|state|country|signature|department|dept|time|age|location|branch|number|no|initial|suffix|mi)$/i;

/**
 * A header, key or tag's field: { type, category } or null. Accepts snake_case, camelCase and SHOUTING_CASE. `by` says
 * what is less sure: a 'person' (Lawyer) or a 'job' (Owner, which a department may be) also stands beside a name, 'loose'
 * only starts with a label (Client Satisfaction), a 'bare' one (Account) may head other words, and after the 'first' of two
 * (Client/Matter) more follows in the cell.
 */
export function fieldOf(header) {
  const h = String(header).replace(/^[\w.-]*:(?=\S)/, '') // an XML namespace prefix
    .replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\-.]+/g, ' ').replace(/ ?#/g, ' number ').replace(/[*"'`:|]/g, '')
    .replace(/\([^()]*\)?\s*$/, '').replace(/\s+/g, ' ').trim().replace(/^names? of (?:the )?(?=.)/i, '').replace(/(?<!\p{L})(\p{L}) (?=\p{L}(?!\p{L}))/gu, '$1'); // D.O.B.
  if (!h || h.length > 60) return null;
  const find = (t) => { for (const [type, category, re, by] of HEADER_RES) if (re.test(t)) return by ? { type, category, by } : { type, category }; return null; };
  const whole = find(h) ?? (/[^\d ] ?\d{1,2}$/.test(h) ? find(h.replace(/ ?\d{1,2}$/, '')) : null); // Phone 2
  if (whole && whole.by !== 'loose') return whole;
  if (/^\P{Ll}*\S-\S\P{Ll}*$/u.test(header)) return null; // a code: DL-REVACCT-PRD
  // two in one: Client/Matter, Name & title, City, State, Zip
  const [one, ...rest] = h.split(/ ?[\/&,+] ?| (?:and|or) /i), first = rest.length ? find(one) : null;
  return first && first.by !== 'loose' && rest.every((t) => BESIDE.test(t) || find(t)) ? (/^(?:PERSON|ORG)$/.test(first.type) ? { ...first, by: 'first' } : first) : whole;
}
