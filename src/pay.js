// Pay found in posting text, and which pay tier applies to you. A tier is {label, min, max, currency, kind}: kind is
// 'base' (annual base salary) or 'ote' (on-target or total earnings, which is never compared with a base-salary floor).
const SYMBOL = {'$': 'USD', '€': 'EUR', '£': 'GBP'};
const NUM = '(\\d{2,3}(?:,\\d{3})+|\\d{2,3}(?:\\.\\d)?\\s?[kK]|\\d{5,7})(?!\\d|,\\d)';
const CUR = '(?:US\\$|[$€£]|USD\\s?|EUR\\s?|GBP\\s?|CAD\\s?|AUD\\s?)';
const RANGE = new RegExp(`(${CUR})\\s?${NUM}\\s*(?:-|–|—|to|and)\\s*(${CUR})?\\s?${NUM}`, 'gi');
const CODE = /\b(USD|EUR|GBP|CAD|AUD|NZD|SGD|CHF)\b|\b(CA|A|NZ|S)\$/i;
const OTHER_PLACE = [[/\b[Cc]anad\w*|\b[Tt]oronto|\b[Vv]ancouver|(?<![A-Za-z])CAN(?![A-Za-z])/, 'CAD'], [/\baustralia\w*|sydney\b/i, 'AUD'], [/\b(new zealand|singapore|hong kong|mexic\w*|taiwan|brazil\w*)\b/i, null]];
const NOT_PAY_BEFORE = /bonus|equity|stock|rsus?\b|sign[- ]?on|stipend|allowance|reimburse|budget|grant|per (hour|day|month|week)|hourly|monthly/i;
const NOT_ANNUAL_AFTER = /^\s*(\/|per\s|an?\s)?\s*(h\b|hr\b|hour|day|week|wk\b|month|mo\b)/i;
const OTE = /\bote\b|on.?target|total (cash|comp|target|pay|earnings)|\btc\b|variable|commission/i;
const POSTED = /salary|base|pay|compensation|range|ote|on.?target|wage|earnings|zone|tier|cash/i;
const money = (s, k) => Number(s.replace(/,/g, '').replace(/\s?k$/i, '')) * (/k$/i.test(s) || k ? 1000 : 1);
// Every annual pay range written in the text, each with the words before it on the same line as its label.
const OTE_DECLARED = /(range|pay|compensation|salary)[^.\n]{0,60}\b(is|are)\b[^.\n]{0,50}(\bOTE\b|on.?target earnings)/i; // "the range provided is the role's OTE range"
export function textPayTiers(text) {
  const tiers = [], seen = new Set(), declared = OTE_DECLARED.test(String(text || ''));
  const lines = String(text || '').slice(0, 60000).split('\n');
  lines.forEach((line, n) => {
    for (const m of line.matchAll(RANGE)) {
      if (tiers.length >= 12) return;
      const [whole, s1, a, s2, b] = m;
      const before = line.slice(Math.max(0, m.index - 400), m.index).replace(/[\s:–—-]+$/, ''), after = line.slice(m.index + whole.length, m.index + whole.length + 60);
      const near = before.split(/(?<=[.!?])\s+/).pop().slice(-150); // the sentence the range ends
      const label = (before.replace(/^[\s\-•*]+/, '').length < 4 ? `${lines[n - 1] || ''} ${before}` : before).replace(/\s+/g, ' ').replace(/^[\s\-•*]+/, '').trim().slice(-140);
      if (!POSTED.test(`${near} ${lines[n - 1] || ''}`) || NOT_PAY_BEFORE.test(near) || NOT_ANNUAL_AFTER.test(after)) continue;
      const k = /k$/i.test(a) || /k$/i.test(b);
      const min = money(a, k && Number(a.replace(/,/g, '')) < 1000), max = money(b, k && Number(b.replace(/,/g, '')) < 1000);
      if (!(min >= 20000 && max >= min && max <= 5000000)) continue;
      const sym = (s2 || s1).trim().toUpperCase().replace(/\s/g, ''), code = `${near} ${after}`.match(CODE);
      let currency = code ? (code[1] || {CA: 'CAD', A: 'AUD', NZ: 'NZD', S: 'SGD'}[code[2].toUpperCase()]).toUpperCase() : /^[A-Z]{3}$/.test(sym) ? sym : sym === 'US$' ? 'USD' : SYMBOL[sym];
      if (!code && sym === '$') for (const [re, c] of OTHER_PLACE) if (re.test(near)) currency = c;
      if (!currency) continue; // which dollar is unknown: not read
      const kind = declared || OTE.test(`${near} ${after.slice(0, 40)}`) ? 'ote' : 'base';
      const key = `${label}|${min}|${max}|${kind}`;
      if (!seen.has(key)) {seen.add(key); tiers.push({label, min, max, currency, kind});}
    }
  });
  return tiers;
}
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
  const regions = (policy.payRegions || []).map(wholeWord);
  const named = regions.length ? same.filter(t => regions.some(r => r.test(t.label))) : [];
  const pool = named.length ? named : same;
  const pick = pool.reduce((a, b) => b.min < a.min ? b : a);
  const ote = tiers.some(t => t.kind === 'ote') ? '; an on-target-earnings range is also posted and is not used' : '';
  const note = same.length > 1 ? (named.length ? `tier matches your region (${pick.label})` : `no tier names your region; lowest ${currency} tier used`) + ote : ote.slice(2) || null;
  return {min: pick.min, max: pick.max, currency, kind: 'base', source: pick.source || legacy, tier: pick.label || null, note};
}
