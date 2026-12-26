// Pay found in posting text, and which pay tier applies to you. A tier is {label, min, max, currency, kind}: kind is
// 'base' (annual base salary) or 'ote' (on-target or total earnings, which is never compared with a base-salary floor).
const SYMBOL = {'$': 'USD', '€': 'EUR', '£': 'GBP'};
const NUM = '(\\d{2,3}(?:,\\d{3})+(?:\\.\\d{2})?|\\d{2,3}(?:\\.\\d)?\\s?[kK]|\\d{5,7})(?!\\d|,\\d)';
const CUR = '(?:US\\$|[$€£]|USD\\s?|EUR\\s?|GBP\\s?|CAD\\s?|AUD\\s?)';
const RANGE = new RegExp(`(${CUR})\\s?${NUM}\\s*(?:-|–|—|to|and)\\s*(${CUR})?\\s?${NUM}`, 'gi');
const CODE = /\b(USD|EUR|GBP|CAD|AUD|NZD|SGD|CHF)\b/i;
// Letters glued to "$" (CA$, C$, A$, S$, NZ$, HK$, NT$ ...) mean another dollar unless it is US$ (the rule Hacker News parsing uses).
const OTHER_DOLLAR_PREFIX = /(?<![A-Za-z])(?!US\$)[A-Za-z]{1,3}\$$/;
// Any money figure, to notice amounts in a pay line that no range consumed.
const AMOUNT = /(?:US\$|[$€£])\s?(\d[\d,.]*)\s?([kK])?/g;
const OTHER_PLACE = [[/\b[Cc]anad\w*|\b[Tt]oronto|\b[Vv]ancouver|(?<![A-Za-z])CAN(?![A-Za-z])/, 'CAD'], [/\baustralia\w*|sydney\b/i, 'AUD'], [/\b(new zealand|singapore|hong kong|mexic\w*|taiwan|brazil\w*)\b/i, null]];
const NOT_PAY_BEFORE = /bonus|equity|stock|rsus?\b|sign[- ]?on|stipend|allowance|reimburse|budget|grant|per (hour|day|month|week)|hourly|monthly/i;
const NOT_ANNUAL_AFTER = /^\s*(\/|per\s|an?\s)?\s*(h\b|hr\b|hour|day|week|wk\b|month|mo\b)/i;
const OTE = /\bote\b|on.?target|total (cash|comp|target|pay|earnings)|\btc\b|variable|commission/i;
const POSTED = /salary|base|pay|compensation|range|ote|on.?target|wage|earnings|zone|tier|cash/i;
const money = (s, k) => Number(s.replace(/,/g, '').replace(/\s?k$/i, '')) * (/k$/i.test(s) || k ? 1000 : 1);
const sentence = text => text.split(/(?<=[.!?])\s/)[0]; // OTE words in the next sentence say nothing about this range
// Every annual pay range written in the text, each with the words before it on the same line as its label.
const OTE_DECLARED = /(range|pay|compensation|salary)[^.\n]{0,60}\b(is|are)\b[^.\n]{0,50}(\bOTE\b|on.?target earnings)/i; // "the range provided is the role's OTE range"
// If a pay line holds an amount that no range read (a typo such as "$204,00", cents or a stray digit), the text pay is
// unknown as a whole: showing only the tiers that did parse could show a "lowest" tier that is not the lowest.
export function textPayTiers(text) {
  const tiers = [], seen = new Set(), declared = OTE_DECLARED.test(String(text || ''));
  let unread = false, tierLine = -9;
  const lines = String(text || '').slice(0, 60000).split('\n');
  lines.forEach((line, n) => {
    const ranges = [...line.matchAll(RANGE)].slice(0, 40);
    for (const x of [...line.slice(0, 2000).matchAll(AMOUNT)].slice(0, 80)) {
      const d = x[1].replace(/[.,]$/, ''), v = Number(/^\d{1,3}(\.\d{3})+$/.test(d) ? d.replace(/\./g, '') : d.replace(/,/g, '')) * (x[2] ? 1000 : 1), end // "$140.400" is 140,400
       = x.index + x[0].length;
      if (!(v >= 20000 && v <= 5000000) || ranges.some(r => x.index >= r.index && x.index < r.index + r[0].length)) continue;
      const near = line.slice(Math.max(0, x.index - 150), x.index).split(/(?<=[.!?])\s+/).pop();
      if ((POSTED.test(`${near} ${lines[n - 1] || ''}`) || tierLine >= n - 1) && !NOT_PAY_BEFORE.test(near) && !NOT_ANNUAL_AFTER.test(line.slice(end, end + 30))) unread = true;
    }
    for (const m of ranges) {
      if (tiers.length >= 12) return;
      const [whole, s1, a, s2, b] = m;
      const before = line.slice(Math.max(0, m.index - 400), m.index).replace(/[\s:–—-]+$/, ''), after = line.slice(m.index + whole.length, m.index + whole.length + 60);
      const near = before.split(/(?<=[.!?])\s+/).pop().slice(-150); // the sentence the range ends
      const label = (before.replace(/^[\s\-•*]+/, '').length < 4 ? `${lines[n - 1] || ''} ${before}` : before).replace(/\s+/g, ' ').replace(/^[\s\-•*]+/, '').trim().slice(-400);
      if (!POSTED.test(`${near} ${lines[n - 1] || ''}`) || NOT_PAY_BEFORE.test(near) || NOT_ANNUAL_AFTER.test(after)) continue;
      const k = /k$/i.test(a) || /k$/i.test(b);
      const min = money(a, k && Number(a.replace(/,/g, '')) < 1000), max = money(b, k && Number(b.replace(/,/g, '')) < 1000);
      if (!(min >= 20000 && max >= min && max <= 5000000)) continue;
      if (OTHER_DOLLAR_PREFIX.test(line.slice(Math.max(0, m.index - 4), m.index + 1))) continue; // CA$, A$, S$ ...: another dollar
      const sym = (s2 || s1).trim().toUpperCase().replace(/\s/g, ''), code = `${near} ${after}`.match(CODE);
      let currency = code ? code[1].toUpperCase() : /^[A-Z]{3}$/.test(sym) ? sym : sym === 'US$' ? 'USD' : SYMBOL[sym];
      if (!code && sym === '$') for (const [re, c] of OTHER_PLACE) if (re.test(near)) currency = c;
      if (!currency) continue; // which dollar is unknown: not read
      const kind = declared || OTE.test(`${near} ${sentence(after.slice(0, 60))}`) ? 'ote' : 'base';
      const key = `${label}|${min}|${max}|${kind}`;
      if (!seen.has(key)) {seen.add(key); tiers.push({label, min, max, currency, kind}); tierLine = n;}
    }
  });
  return unread ? [] : tiers;
}
// US states: code to name. A state entry in payRegions ("CA") matches only that state's code and name in a tier label
// ("California", "CA" as a token); it never implies a metro, because a tier for "SF, NYC, Sea, LA" would overstate pay for
// someone elsewhere in the state. Metros are separate entries you list yourself (see METROS).
export const US_STATES = {AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington State', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', DC: 'Washington D.C.'};
const METROS = {'sf bay area': ['SF Bay Area', 'Bay Area', 'San Francisco', 'SF', 'Silicon Valley', 'San Jose'], 'los angeles': ['Los Angeles', 'LA'], 'san diego': ['San Diego'], nyc: ['NYC', 'New York City', 'Brooklyn'], seattle: ['Seattle', 'Sea'], austin: ['Austin'], boston: ['Boston'], denver: ['Denver', 'Boulder'], chicago: ['Chicago'], 'washington dc': ['Washington DC', 'Washington D.C.', 'D.C.']};
// What a region entry matches. A state matches its code and name only: not "LA" (Los Angeles) for Louisiana, not plain
// "New York" for NY (a city, listed beside others), and not a place a label puts "(within ...)" or "Los Angeles CA".
const STATE_NAMES = {NY: /New York State|New York\s*\(/i, LA: /Louisiana/i, WA: /Washington State/i};
export function regionMatchers(regions) {
  const state = [], metro = [];
  for (const r of regions) {
    const t = r.trim(), key = t.toLowerCase();
    const code = Object.keys(US_STATES).find(c => c === t || US_STATES[c].toLowerCase() === key || US_STATES[c].replace(/ State$/, '').toLowerCase() === key);
    if (!code) {metro.push(...[t, ...(Object.hasOwn(METROS, key) ? METROS[key] : [])].map(wholeWord)); continue;}
    if (STATE_NAMES[code]) state.push(STATE_NAMES[code]);
    else state.push(wholeWord(US_STATES[code]));
    if (code !== 'LA') state.push(wholeWord(code)); // a user's "LA" means Louisiana here; for Los Angeles list "Los Angeles"
    if (code === 'NY') state.push(wholeWord('NY'));
  }
  return {state, metro};
}
const STATE_CLEAN = [/(?:[A-Z][A-Za-z.]*\s?){1,3}\(\s*within[^)]*\)/g, /[A-Z][a-z]{2,}(?:\s[A-Z][a-z]+)*,?\s+[A-Z]{2}\b/g];
const labelMentions = (label, {state, metro}) => {
  const plain = label.replace(/\b(outside|excluding|except)\b[^,;)]*/gi, ' '); // "outside of the Bay area" names no region
  const place = STATE_CLEAN.reduce((x, re) => x.replace(re, ' '), label).replace(/\b(outside|excluding|except)\b[^,;)]*/gi, ' ');
  return state.some(r => r.test(place)) || metro.some(r => r.test(plain));
};
const wholeWord = t => new RegExp(`(?<![A-Za-z])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z])`, t.length <= 3 && t === t.toUpperCase() ? '' : 'i');
// The pay that applies to you: base pay in your currency only (other currencies and OTE are never compared). With
// several tiers, one whose label names a place in policy.payRegions (e.g. "CA") is used; if none does, the lowest tier.
export function effectivePay(job, policy = {}) {
  const tiers = job.payTiers?.length ? job.payTiers : Number.isFinite(job.salaryMin) && job.salaryMin > 0 ? [{label: '', min: job.salaryMin, max: job.salaryMax, currency: job.currency, kind: 'base'}] : [];
  const legacy = job.provider === 'hn' ? 'post header' : 'api';
  const currency = policy.currency || 'USD';
  const base = tiers.filter(t => t.kind !== 'ote');
  const same = base.filter(t => t.currency === currency);
  const none = {min: null, max: null, currency: null, kind: null, source: null, tier: null, note: null};
  if (!same.length) {
    const other = base.map(t => t.currency).find(Boolean);
    return {...none, note: other ? `pay in ${other}, not compared with ${currency}` : tiers.some(t => t.kind === 'ote') ? 'pay posted as on-target earnings only, not compared with a base-salary floor' : null};
  }
  const regions = regionMatchers(policy.payRegions || []);
  const named = regions.state.length + regions.metro.length ? same.filter(t => labelMentions(t.label, regions)) : [];
  const pool = named.length ? named : same;
  const pick = pool.reduce((a, b) => b.min < a.min ? b : a);
  const ote = tiers.some(t => t.kind === 'ote') ? '; an on-target-earnings range is also posted and is not used' : '';
  const note = same.length > 1 ? (named.length ? (named.length > 1 ? `${named.length} tiers name your region; the lowest used (${pick.label})` : `tier matches your region (${pick.label})`) : `no tier names your region; lowest ${currency} tier used`) + ote : ote.slice(2) || null;
  return {min: pick.min, max: pick.max, currency, kind: 'base', source: pick.source || legacy, tier: pick.label || null, note};
}
