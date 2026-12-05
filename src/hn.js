import {decode, listing, annualRange} from './core.js';
// Hacker News "Ask HN: Who is hiring?" through the public Algolia API (CORS-enabled, no key). Comments are free text
// written by strangers: they are decoded to plain text, parsed conservatively and only ever shown as text.
const SEARCH = 'https://hn.algolia.com/api/v1/search_by_date?tags=story,author_whoishiring&hitsPerPage=50';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const parseMonth = m => {
  if (m == null || m === '' || m === 'latest') return null;
  const hit = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(m).trim());
  if (!hit) throw new Error('Choose a month as YYYY-MM, e.g. 2026-12, or leave it blank for the latest thread');
  return `${MONTHS[Number(hit[2]) - 1]} ${hit[1]}`;
};
const FIREBASE = 'https://hacker-news.firebaseio.com/v0/item/';
const TITLE = /^Ask HN: Who is hiring\? \(([A-Z][a-z]+ \d{4})\)$/;
// Plain text from an HN comment: links become their real address (the visible text is often shortened), paragraph
// breaks become line breaks, other tags vanish, then entities are decoded exactly once.
export function commentText(html) {
  return decode(String(html || '').slice(0, 60000)
    .replace(/<a\b[^>]*?\bhref="([^"]*)"[^>]*>[\s\S]*?<\/a>/gi, ' $1 ')
    .replace(/<(br|p)\b[^>]*>/gi, '\n').replace(/<\/(pre|li|ul|ol)>/gi, '\n').replace(/<[^>]*>/g, ''))
    .replace(/[ \t ]+/g, ' ').replace(/ *\n[\s]*/g, '\n').trim();
}
// Pay is read from the header line only, and only when it is unmistakably one annual range in one known currency.
// Headers are cut to 1,000 characters before any pattern runs (real ones are under 1,400), so a hostile post
// cannot freeze the page with a long run of digits.
const SYMBOL = {'$': 'USD', '€': 'EUR', '£': 'GBP'};
const SYMBOL_CODES = {'$': ['USD', 'CAD', 'AUD'], '€': ['EUR'], '£': ['GBP']};
const CODE = /\b(USD|EUR|GBP|CAD|AUD|CHF)\b/g;
const NUM = '(\\d{1,3}(?:,\\d{3}){1,3}|\\d{1,9}(?:\\.\\d{1,3})?)\\s*(k)?';
const RANGE = new RegExp(`([$€£])?\\s*${NUM}\\s*(?:-|–|—|\\bto\\b)\\s*([$€£])?\\s*${NUM}`, 'gi');
// Any amount: a symbol before a figure, or a figure before a currency code. Used to spot extra figures (per-role pay).
const AMOUNT = new RegExp(`[$€£]\\s*${NUM}|\\b${NUM}\\s*(?:USD|EUR|GBP|CAD|AUD|CHF)\\b`, 'gi');
const NOT_ANNUAL = /\/\s*(h|hr|hour|day|d|wk|week|mo|month)\b|\b(per|an?)\s+(hour|day|week|month)|\b(hourly|daily|weekly|monthly)\b/i;
// Which dollar? Letters before "$" (NT$, MX$, S$, R$, CA$ ...) mean another currency unless it is US$.
const OTHER_DOLLAR_PREFIX = /(?<![A-Za-z])(?!US\$)[A-Z]{1,3}\$/i;
const OTHER_DOLLAR_PLACE = /\b(canad\w*|australia\w*|new zealand|singapore|hong kong|mexic\w*|taiwan|brazil\w*|toronto|vancouver|sydney)\b/i;
const TOTAL_ONLY = /\b(ote|on.?target|total comp\w*|commission|variable|tc|total)\b|all[- ]in|cash\s*\+\s*equity|incl\w*\.?\s+equity/i;
const QUALIFIER = /^\s*\(\s*(?:[^)]*\b(?:junior|jr|senior|sr|staff|principal|mid|entry|lead|intern\w*|engineer\w*|developer\w*|designer\w*|manager|director|scientist\w*|analyst\w*)\b)/i;
export function headerPay(header) {
  header = String(header).slice(0, 1000);
  const none = annualRange([]);
  if (NOT_ANNUAL.test(header)) return none; // any hourly/monthly figure in the header makes the whole header unsure
  let offset = 0;
  const found = header.split('|').flatMap(seg => {const at = offset; offset += seg.length + 1; return [...seg.matchAll(RANGE)].filter(m => !/^\s*(%|m\b|million|bn?\b)/i.test(seg.slice(m.index + m[0].length))).map(m => ({m, seg, at}));});
  if (found.length !== 1) return none; // no range, or several (roles or regions with different pay)
  const {m: [whole, s1, a, k1, s2, b, k2], seg, at, m: {index}} = found[0];
  const after = seg.slice(index + whole.length), before = seg.slice(0, index);
  // Total pay (TC, OTE, all-in, commission) is accepted only when "base" sits right next to the range.
  const baseNext = /^\s*base\b/i.test(after) || /\bbase[:\s]*$/i.test(before);
  const total = TOTAL_ONLY.test(header);
  if (total && !baseNext) return none;
  // One range, no other pay figures: a second amount may be another role's pay (unless it is the OTE note beside "base").
  if (!total) {
    const rangeStart = at + index, rangeEnd = rangeStart + whole.length;
    if ([...header.matchAll(AMOUNT)].some(x => x.index < rangeStart || x.index >= rangeEnd)) return none;
  }
  // A role qualifier after the range, or several roles in the range's own segment, means it is not for every role.
  if (QUALIFIER.test(after)) return none;
  if (seg.split(/,|\band\b|\/|&/i).filter(part => ROLE.test(part)).length > 1) return none;
  const kAny = k1 || k2;
  const num = (x, k) => Number(x.replace(/,/g, '')) * (k || (kAny && Number(x.replace(/,/g, '')) < 1000) ? 1000 : 1);
  const min = num(a, k1), max = num(b, k2);
  const codes = new Set(header.toUpperCase().match(CODE) || []);
  const symbol = s1 || s2;
  if (codes.size > 1 || (!codes.size && !symbol)) return none; // currency must be stated, once
  // A code elsewhere in the header must agree with the range's own symbol (EUR with €, GBP with £, USD/CAD/AUD with $).
  if (symbol && codes.size && ![...codes].every(c => SYMBOL_CODES[symbol].includes(c))) return none;
  if (OTHER_DOLLAR_PREFIX.test(header)) return none; // NT$, MX$, S$, R$ ...: not US dollars
  if (symbol === '$' && !codes.size && OTHER_DOLLAR_PLACE.test(header)) return none; // which dollar is unknown
  if (!(min >= 20000 && max >= min && max <= 5000000)) return none;
  return annualRange([{min, max, currency: codes.size ? [...codes][0] : SYMBOL[symbol]}]);
}
const ROLE = /\b(engineer\w*|developer\w*|programmer|designer|architect\w*|scientist\w*|analyst\w*|manager|director|lead|head of|founder|cto|ceo|vp|vpe|sre|devops|researcher|administrator|sysadmin\w*|recruiter|intern\w*|product|support|swe|fde|pm|qa|security|specialist|consultant|writer|marketer|marketing|sales|accountant)\b/i;
const NOT_PLACE = /^(full[- ]?time|part[- ]?time|contract\w*|visa\b.*|equity|apply\b.*|https?:\/\/\S+|\S+@\S+)$/i;
const LINK = /https?:\/\/[^\s<>"')\]]+/i;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const STYLE = /\b(remote|hybrid|on-?site)\b/i;
const PAYISH = new RegExp(`[$€£]|${RANGE.source}`, 'i');
const isRole = x => /^roles?:/i.test(x) || ROLE.test(x);
const companyName = x => {
  try {if (/^https?:\/\//i.test(x)) return new URL(x).hostname.replace(/^www\./, '');} catch { /* not a URL */ }
  return x.slice(0, 100);
};
const hasRemote = s => /\bremote\b/i.test(s) && !/\b(no|not|non)[- ]remote\b|\bremote\b[^|]{0,12}\bnot\b|\bremote\s*[:?]?\s*no\b/i.test(s);
// Any of these anywhere in the place text of the header cancels a remote claim (per-segment checks missed "Remote | ONSITE").
const NOT_REMOTE = /\b(hybrid|on-?site|in-?office|in[- ]person|mostly|some remote|occasional\w*)\b/i;
// One top-level comment -> one listing, or null when it is chatter rather than a posting (a posting has a pipe-separated header).
export function parseComment(storyId, comment, now = Date.now()) {
  const text = commentText(comment?.text);
  const header = text.split('\n')[0].slice(0, 1000);
  const parts = header.split('|').map(x => x.trim()).filter(Boolean);
  if (!header || !Number.isInteger(comment.id) || comment.dead || comment.deleted) return null;
  // No pipe-separated header: keep the post (it may still be a job) but flag it and read nothing structured from it.
  const lowConfidence = parts.length < 3;
  const rest = lowConfidence ? [] : parts.slice(1);
  const roles = rest.filter(isRole).map(x => x.replace(/^roles?:\s*/i, ''));
  const pay = lowConfidence ? annualRange([]) : headerPay(header);
  // Whatever is not company, role, pay or a plain employment term is the place (and work-style) text.
  const places = rest.filter(x => !NOT_PLACE.test(x) && !PAYISH.test(x) && (!isRole(x) || STYLE.test(x)));
  const scan = text.slice(0, 20000);
  const link = scan.match(LINK)?.[0].replace(/[.,;:!?]+$/, '') || '', email = scan.match(EMAIL)?.[0] || '';
  const mentionsRemote = places.some(hasRemote) && !NOT_REMOTE.test(places.join(' | '));
  const payUnread = !lowConfidence && pay.salaryMin == null && PAYISH.test(header);
  return {
    ...listing('hn', String(storyId), String(comment.id), {
      company: companyName(parts[0] || header), title: roles.join(' / '), location: places.join('; '), remote: mentionsRemote, description: text,
    }, now),
    ...pay, lowConfidence, payUnread, contact: (link || email).slice(0, 300) || null, postedAt: Number.isFinite(comment.time) ? comment.time * 1000 : null,
  };
}
// What the CLI prints, and whether the run counts as clean: any comment that failed to load makes the result incomplete.
export function hnSummary({title, comments, failed, jobs}) {
  const text = `${title}: ${jobs.length} listings from ${comments} top-level comments${failed ? ` (${failed} of ${comments} comments failed to load, so this list is incomplete)` : ''}, ${jobs.filter(j => j.salaryMin).length} with a posted annual pay range, ${jobs.filter(j => j.lowConfidence).length} without a structured header.`;
  return {text, ok: failed === 0};
}
export async function discoverHN(month, request = fetch, onProgress) {
  const wanted = parseMonth(month);
  const get = async url => {
    const res = await request(url, {signal: AbortSignal.timeout(20000), redirect: 'error'});
    if (!res.ok) throw new Error(`Hacker News: HTTP ${res.status}`);
    return res.json();
  };
  const found = await get(wanted ? `${SEARCH}&query=${encodeURIComponent(`Who is hiring? (${wanted})`)}` : SEARCH);
  const story = (found?.hits || []).find(h => TITLE.test(h.title) && (!wanted || TITLE.exec(h.title)[1] === wanted) && /^\d{1,12}$/.test(String(h.objectID)));
  if (!story) throw new Error(wanted ? `No "Who is hiring?" thread found for ${wanted}` : 'No "Who is hiring?" thread found');
  // Algolia finds the story but drops some comments; Firebase lists every top-level comment (also CORS-enabled).
  const kids = (await get(`${FIREBASE}${story.objectID}.json`))?.kids;
  if (!Array.isArray(kids) || kids.length > 5000 || !kids.every(Number.isInteger)) throw new Error('Invalid Hacker News thread');
  const comments = new Array(kids.length);
  let next = 0, done = 0;
  await Promise.all(Array.from({length: 8}, async () => {
    while (next < kids.length) {
      const i = next++;
      try {comments[i] = await get(`${FIREBASE}${kids[i]}.json`);} catch {comments[i] = null;}
      onProgress?.(++done, kids.length);
    }
  }));
  const now = Date.now();
  const jobs = comments.map((c, i) => c?.type === 'comment' && c.id === kids[i] ? parseComment(story.objectID, c, now) : null).filter(Boolean);
  const failed = comments.filter(c => c === null).length;
  return {title: story.title, comments: kids.length, failed, jobs};
}
