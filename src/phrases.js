// What reads like a name in Title Case and is none: words that common-words.js lacks, and set phrases.

// Everyday words and short forms of office papers that SCOWL's common words (common-words.js) lack; none is a name
export const NEW_WORDS = `online offline website websites webinar webinars podcast podcasts app apps login logout signup username usernames url urls
  browser browsers laptop laptops smartphone smartphones download downloads uploads backup backups inbox timestamp timestamps timeline timelines
  roadmap roadmaps workflow workflows workstream workstreams walkthrough handoff rollout headcount backfill onboarding offboarding outreach metrics
  benchmark benchmarks benchmarking checklist checklists playbook templates placeholder deliverable deliverables stakeholder stakeholders attendee
  attendees approver approvers policyholder policyholders consignee shipper claimant claimants borrower borrowers lender lenders lessee cybersecurity
  cyber malware ransomware phishing firewall firewalls authentication biometric biometrics metadata backend frontend middleware microservices
  deployment endpoint endpoints config setup startup startups fintech biotech crypto cryptocurrency blockchain bitcoin ecommerce omnichannel
  influencer influencers hashtag chatbot voicemail multimedia videoconference telehealth telemedicine wellness mindfulness sustainability governance
  oncology demographics demographic ethnicity societal regulatory mitigation remediation liquidity volatility profitability creditworthiness issuance
  accrual accruals amortization payout payouts clawback tranche tranches deductible deductibles copay copays coinsurance reimbursable forfeiture
  restatement reconsideration rectification attestation certification notarization exclusions referral referrals filings pleadings appellate
  hereinafter hereof hereto hereunder whereof pecuniary annum promotional signage upcoming seamless actionable exploratory systemic behaviors
  subcontractor subcontractors reseller resellers preapproval geopolitical pandemic covid messaging troubleshooting hydration inbound freelancer
  freelancers counterparty counterparties receivable receivables payables subtotal residency revocable disambiguation fallback cohort cohorts euros
  usd gbp eur jpy chf aud cny http https www utf xml json html pdf png jpeg jpg api apis ip ipv ssn cvv iban isin bic cagr kpi kpis sla slas sku skus
  acv crm erp hr vp svp evp fte pto eod eow eta fyi faq faqs ctr cta hvac bmi hiit gb mb kb ssd utc gmt pm ii iii iv vi vii viii ix xi xii dd mm yyyy
  tel ext ref req qty etc btw asap tbd tba po pre mid docs ops org demo tech specs spec reps ach qa fy`;

// Set phrases of business, health and court papers: Cash Flow, Health Insurance, Risk Management. A rule's find that lies
// inside one is dropped (engine.js). A longer name stays: Teche Health Insurance, Health Management Systems, Inc. Left out
// on purpose is what is also somebody's name: Waste Management, World Bank, White House.
const list = (s) => s.trim().replace(/\s*\|?\n\s*/g, '|').replaceAll(' ', String.raw`[ \t]+`);

// What a department, a service or a kind of insurance is about, and what such a thing is called: one to three words of
// AREA and one of HEAD name nobody.
const AREA = list(`
  accounting|accounts?|administrative|advisory|assets?|automobile|banking|benefits?|branch|brokerage|budget|business|campaign|capital|car|care|case|cash|change
  claims?|client|clinical|cloud|collections?|commercial|communications?|community|compensation|compliance|consulting|consumer|content|contract|corporate|credit
  crisis|customer|cyber|data|debt|dental|design|digital|disability|disaster|distribution|document|economic|education|educational|electronic|emergency|employee
  employment|energy|engineering|environmental|equipment|estate|events?|executive|expense|facilit(?:y|ies)|family|field|finance|financial|fleet|food|fraud|general
  grants?|group|guest|health|healthcare|help|home|homeowners?|hospitality|housing|hr|human|human resources|identity|incident|information|inventory|investment
  investor|it|knowledge|labor|legal|liability|life|litigation|loan|logistics|maintenance|managed|marketing|media|medical|medication|mental|mobile|mortgage
  municipal|network|nursing|nutrition|occupational|office|online|operating|operational|operations|order|pain|parking|patient|payment|payroll|pension|people|performance
  personal|personnel|pharmacy|planning|portfolio|premium|private|process|procurement|product|production|professional|program|project|property|protective|public
  purchasing|quality|real estate|records?|recovery|recruitment|regional|regulatory|relationship|rental|renters?|research|reservations?|residential|retail
  retirement|revenue|risk|safety|sales|security|senior|shared|shipping|social|software|staff|staffing|strategic|stress|students?|supplier|supply chain|support
  sustainability|talent|tax|technical|technology|telecommunications|time|training|transaction|transportation|travel|treasury|user|vehicle|vendor|vision
  volunteer|warehouse|water|wealth|web|welfare|wellness|workers['’]? compensation|workforce|youth`);
const HEAD = list(`
  services?|management|insurance|departments?|dept|office|solutions|systems?|technolog(?:y|ies)|consulting|analytics|engineering|training|teams?|committee
  polic(?:y|ies)|plans?|programs?|support|operations|communications|development|planning|media|agreements?|forms?|reports?|records?|notices?|requests?|numbers?
  information|details|profiles?|accounts?|statements?|cards?|fees?|strateg(?:y|ies)|settings|address(?:es)?|guides?|volunteers?`);
const SET = list(`
  cash (?:flows?|equivalents)|(?:working|venture|human|share|social) capital|human resources|quality (?:assurance|control)|contact information
  (?:routing|phone|telephone|social security|account|tracking) numbers?|identifier code|job title|api keys?|error codes?|price list|(?:line|product|invoice) (?:items?|lines?)
  (?:credit|debit|gift|payment|business|membership|punch|score|rate|report) cards?|(?:common|preferred|treasury|capital) stocks?|municipal bonds?
  treasury (?:bills?|bonds?|notes?)|(?:bond|mutual|hedge|pension|trust|index|investment|emergency|reserve|sinking|money market|growth|equity|retirement) funds?
  general (?:ledger|counsel|data protection|election|merchandise|deductible|directorate)|grace period|early bird|(?:credit|trade|labor|labour|student) union
  (?:high|middle|elementary|primary|secondary|law|medical|business|summer|graduate|public|private|nursing) schools?|(?:high school|associate|bachelor|master)(?:['’]s)? (?:diploma|degree)
  masters? of business administration|(?:law|accounting|consulting|brokerage|insurance) (?:firms?|company)|(?:post|head|main|home|regional|branch|back|front) office
  (?:fire|police|sheriff['’]s) department|(?:school|advisory|executive|supervisory|editorial|parole) board|(?:town|city|county|parish|student) council|(?:town|city) hall
  (?:governing|martial|applicable|case|common|civil|criminal|international|federal|state) law|statement of work|bill of (?:sale|lading|materials)|rich text|sterling silver
  golden rule|power plants?|foster care|(?:spring|summer|winter|lunch|coffee) breaks?|merry christmas|christmas (?:party|eve|day)|medical history
  (?:emergency|past|general|current|prior|family) medical|(?:major )?depressive disorder|(?:senior|junior|branch|personal|certified|annual|quarterly|consolidated|audited|interim) financial
  (?:renewable|solar|wind|clean|green|nuclear) energy|(?:public|mental|home|occupational|behaviou?ral|environmental|reproductive) health|(?:social|news|print|digital|mass) media
  supply chain|information technology|(?:customer|client|patient|employee|account) success|success (?:manager|team)s?|(?:lord )?chief (?:justice|constable|complaint|judge)
  wall street|sir or madam|northern ireland|unique (?:id|value)|grant application|issuing authority|in witness whereof`);
const PHRASE = new RegExp(String.raw`(?<![\p{L}\p{N}&'’-])(?:(?:(?:${SET}|${AREA})(?:[ \t]*[&,/][ \t]*|[ \t]+(?:and[ \t]+)?)){1,3}(?:${HEAD})|${SET})(?![\p{L}\p{N}]|['’]\p{L}|-\p{L})`, 'giu');

/** Whether text[start, end) lies inside such a phrase: a function over one text's phrases. */
export function inPhrase(text) {
  const at = [...text.matchAll(PHRASE)].map((m) => [m.index, m.index + m[0].length]);
  return (start, end) => {
    let lo = 0, hi = at.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (at[mid][1] < end) lo = mid + 1; else hi = mid; }
    return lo < at.length && at[lo][0] <= start;
  };
}
