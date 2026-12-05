import {assessImpact, impactPolicy, impactReasons} from './impact.js';
export const SUPPORT = 'https://www.evolvetech.dev/play/fairground/#/about';
export const KIND = 30382; // Experimental application-specific addressable event.
export const TOPIC = 'evolve-jobs-v1';
let matcher = {contains: (text, term) => text.includes(term), salaryMeets: (min, floor) => Number.isFinite(min) && min > 0 && min >= floor};
export function setMatcher(engine) {matcher = engine;}
const slug = /^[a-zA-Z0-9_-]{1,100}$/;
// Public job-board APIs. Each provider's listing URLs are rebuilt from its own IDs, never taken from the response,
// so a listing passed around over Nostr cannot send a private application somewhere else.
const API = {
  lever: board => `https://api.lever.co/v0/postings/${board}?mode=json`,
  greenhouse: board => `https://boards-api.greenhouse.io/v1/boards/${board}/jobs?content=true&pay_transparency=true`,
  ashby: board => `https://api.ashbyhq.com/posting-api/job-board/${board}?includeCompensation=true`,
  // Hacker News "Who is hiring?": the board is the monthly story ID, a posting is one top-level comment (see hn.js).
  hn: board => `https://hn.algolia.com/api/v1/items/${board}`,
};
const POSTING_ID = {lever: /^[a-zA-Z0-9-]{1,100}$/, greenhouse: /^[0-9]{1,20}$/, ashby: /^[0-9a-fA-F-]{36}$/, hn: /^[0-9]{1,12}$/};
const PAGES = {
  lever: (board, id) => [`https://jobs.lever.co/${board}/${id}`, `https://jobs.lever.co/${board}/${id}/apply`],
  greenhouse: (board, id) => [`https://job-boards.greenhouse.io/${board}/jobs/${id}`, `https://job-boards.greenhouse.io/${board}/jobs/${id}`],
  ashby: (board, id) => [`https://jobs.ashbyhq.com/${board}/${id}`, `https://jobs.ashbyhq.com/${board}/${id}/application`],
  hn: (board, id) => [`https://news.ycombinator.com/item?id=${id}`, `https://news.ycombinator.com/item?id=${id}`],
};
export const PROVIDERS = Object.keys(API);
// "greenhouse:northbeam", "ashby:resend", "lever:filevine", or a bare Lever board name as in older configurations.
export function parseBoard(spec) {
  const parts = String(spec).trim().split(':');
  const [provider, board] = parts.length === 1 ? ['lever', parts[0]] : [parts[0].toLowerCase(), parts.slice(1).join(':')];
  if (!Object.hasOwn(API, provider)) throw new Error(`Unsupported job board provider "${provider}" (use ${PROVIDERS.join(', ')})`);
  if (!slug.test(board)) throw new Error(`Invalid ${provider} board name`);
  return {provider, board};
}
export function boardURL(board, provider = 'lever') {
  const p = parseBoard(`${provider}:${board}`);
  return API[p.provider](p.board);
}
const ENTITIES = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' '};
const codePoint = e => {
  const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
};
export const decode = s => s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, e) => e[0] === '#' ? codePoint(e) : ENTITIES[e.toLowerCase()] ?? m);
// Plain text from HTML (Greenhouse sends it entity-escaped). Block ends become line breaks so impact
// scoring can drop benefits lines. The result is only ever shown as text, never as markup.
export function htmlText(html) {
  return decode(decode(String(html || ''))
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(br|\/p|\/li|\/h[1-6]|\/div|\/ul|\/ol)\b[^>]*>/gi, '\n').replace(/<li\b[^>]*>/gi, '\n- ').replace(/<[^>]*>/g, ' '))
    .replace(/[ \t ]+/g, ' ').replace(/ *\n[\s]*/g, '\n').trim();
}
// Posting dates come only from the employer API's own fields and are kept with the field's name, so a date is never
// shown without saying what it is. A missing, unparsable or future date is unknown (null), never a guess.
export function apiDate(value, field, now = Date.now()) {
  const at = typeof value === 'number' ? value : typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) ? Date.parse(value) : NaN;
  return Number.isFinite(at) && at >= Date.UTC(2000, 0, 1) && at <= now + 300000 ? {at, field} : null;
}
const dateFields = (posted, updated, payField = false) => ({payField,listedAt: posted?.at ?? null, listedField: posted?.field ?? null, updatedAt: updated?.at ?? null, updatedField: updated?.field ?? null});
export const listing = (provider, board, id, fields, now) => {
  const [url, applyUrl] = PAGES[provider](board, id);
  return {version: 1, id: `${provider}:${board}:${id}`, provider, board, postingId: id, company: board, ...fields,
    title: String(fields.title || '').slice(0, 300), location: String(fields.location || '').slice(0, 300),
    description: String(fields.description || '').slice(0, 50000), url, applyUrl, fetchedAt: now};
};
// One currency and a positive lower bound, or no pay at all: a floor must never pass on a guess.
export function annualRange(ranges) {
  const ok = ranges.filter(r => Number.isFinite(r.min) && r.min > 0 && /^[A-Z]{3}$/.test(r.currency || ''));
  if (!ok.length || ok.length !== ranges.length || new Set(ok.map(r => r.currency)).size !== 1) return {salaryMin: null, salaryMax: null, currency: null};
  const maxes = ok.map(r => r.max).filter(x => Number.isFinite(x) && x > 0);
  return {salaryMin: Math.min(...ok.map(r => r.min)), salaryMax: maxes.length ? Math.max(...maxes) : null, currency: ok[0].currency};
}
export function normalize(board, post, now = Date.now()) {
  boardURL(board);
  if (!POSTING_ID.lever.test(post.id)) throw new Error('Invalid posting ID');
  const salary = post.salaryRange || {};
  const annual = ['per-year', 'per-year-salary'].includes(salary.interval) && /^[A-Z]{3}$/.test(salary.currency || ''); // an unvalidated currency string could carry terminal escapes
  return {
    ...listing('lever', board, post.id, {
      title: post.text, location: post.categories?.location, remote: post.workplaceType === 'remote',
      ...dateFields(apiDate(post.createdAt, 'createdAt', now), null, !!post.salaryRange),
      description: [post.descriptionPlain, ...(post.lists || []).map(x => x.content?.replace(/<[^>]*>/g, ' ')), post.additionalPlain].filter(Boolean).join('\n'),
    }, now),
    salaryMin: annual && Number.isFinite(salary.min) && salary.min > 0 ? salary.min : null,
    salaryMax: annual && Number.isFinite(salary.max) && salary.max > 0 ? salary.max : null,
    currency: annual ? salary.currency : null,
  };
}
export function normalizeGreenhouse(board, post, now = Date.now()) {
  boardURL(board, 'greenhouse');
  const id = String(post.id);
  if (!POSTING_ID.greenhouse.test(id)) throw new Error('Invalid posting ID');
  // Greenhouse ranges carry no pay interval. Keep base-salary ranges only, and treat anything under 20,000 as
  // hourly or monthly (unknown): misreading can only make pay look lower, never clear a floor it shouldn't.
  // Employers put the on-target-earnings note on one range's blurb only, so the rule applies to the whole posting:
  // if any range mentions OTE, commission, variable or total pay, no range can be trusted as base.
  const all = post.pay_input_ranges || [];
  const total = /on.?target|\bote\b|commission|variable|total\s+(comp|cash|pay|rewards|target)|base\s*\+|\btc\b|all.in|hour|month/i;
  const noBase = all.some(r => total.test(`${r.title || ''} ${r.blurb || ''}`));
  // Bonus or equity ranges are dropped by title only (boilerplate blurbs like "salary and equity package" are fine),
  // unless the title says it is the base ("Annual base salary range (excluding equity and bonus)").
  const base = noBase ? [] : all.filter(r => !/bonus|equity/i.test(r.title || '') || /\bbase\b|excluding/i.test(r.title || ''));
  const ranges = base.map(r => ({min: r.min_cents / 100, max: r.max_cents / 100, currency: r.currency_type}));
  const pay = ranges.every(r => r.min >= 20000) ? annualRange(ranges) : annualRange([]);
  // The posted location is what the candidate sees. Office names are internal groupings (a "Remote - Canada" role
  // can sit under a "Remote, United States" office), so they are used only when no location is posted.
  const places = post.location?.name ? [post.location.name] : (post.offices || []).map(o => o?.name).filter(Boolean);
  return {...listing('greenhouse', board, id, {
    title: post.title, location: places.join('; '), ...dateFields(apiDate(post.first_published, 'first_published', now), apiDate(post.updated_at, 'updated_at', now), all.length > 0), remote: places.some(p => /\bremote\b/i.test(p) && !/\b(no|non|not)[- ]remote|remote (is )?not (available|offered|possible)|hybrid|on-?site|in[- ]person|remote\s*\d/i.test(p)), description: htmlText(post.content),
  }, now), ...pay};
}
export function normalizeAshby(board, post, now = Date.now()) {
  boardURL(board, 'ashby');
  if (!POSTING_ID.ashby.test(post.id || '')) throw new Error('Invalid posting ID');
  if (post.isListed === false) return null;
  const salary = (post.compensation?.summaryComponents || []).filter(c => c.compensationType === 'Salary');
  const pay = salary.every(c => c.interval === '1 YEAR')
    ? annualRange(salary.map(c => ({min: c.minValue, max: c.maxValue, currency: c.currencyCode}))) : annualRange([]);
  const places = [post.location, ...(post.secondaryLocations || []).map(l => typeof l === 'string' ? l : l?.location), post.address?.postalAddress?.addressCountry].filter(Boolean);
  return {...listing('ashby', board, post.id, {
    title: post.title, location: [...new Set(places)].join('; '), ...dateFields(apiDate(post.publishedAt, 'publishedAt', now), null, (post.compensation?.summaryComponents || []).some(c => c.compensationType === 'Salary')), // Live Ashby sends isRemote: true together with workplaceType 'Hybrid'; the workplace type is the stricter field.
    remote: post.workplaceType ? post.workplaceType === 'Remote' : post.isRemote === true,
    description: post.descriptionPlain || htmlText(post.descriptionHtml),
  }, now), ...pay};
}
const NORMALIZE = {lever: normalize, greenhouse: normalizeGreenhouse, ashby: normalizeAshby};
export async function discover(spec, request = fetch, now = Date.now()) {
  const {provider, board} = parseBoard(spec);
  if (provider === 'hn') throw new Error('Load Hacker News threads with the Hacker News source (CLI: discover-hn [YYYY-MM])');
  const res = await request(API[provider](board), {signal: AbortSignal.timeout(20000), redirect: 'error'});
  if (!res.ok) throw new Error(`${provider[0].toUpperCase() + provider.slice(1)} ${board}: HTTP ${res.status}`);
  const data = await res.json();
  const rows = provider === 'lever' ? data : data?.jobs;
  if (!Array.isArray(rows) || rows.length > 20000) throw new Error('Invalid board response');
  return rows.map(row => NORMALIZE[provider](board, row, now)).filter(Boolean);
}
export function validatePolicy(p) {
  if (!Number.isFinite(p.minAnnual) || p.minAnnual <= 0 || !/^[A-Z]{3}$/.test(p.currency || '')) throw new Error('Set a positive annual pay floor and ISO currency');
  for (const key of ['titleTerms', 'requiredTerms', 'excludedTerms', 'locations']) {
    if (!Array.isArray(p[key]) || p[key].some(x => typeof x !== 'string' || !x.trim())) throw new Error(`Invalid ${key}`);
  }
  if (!p.titleTerms.length || !p.requiredTerms.length || (!p.remoteOnly && !p.locations.length)) throw new Error('Set role, qualification and location rules');
  if (p.maxAgeDays !== undefined && (!Number.isInteger(p.maxAgeDays) || p.maxAgeDays < 1 || p.maxAgeDays > 3650)) throw new Error('Maximum posting age must be a whole number of days, or left off');
  if (p.impact !== undefined) impactPolicy(p.impact);
  return p;
}
// companies: optional curated company facts for impact scoring (see impact.js), keyed by companyKey().
export const NO_PAY = 'Annual salary floor or currency not confirmed';
export const REVIEW_GROUP = 'needs review (pay not posted or not read)';
export const STALE_DAYS = 45;
// HN posts say "US", "USA" or "North America" where a rule says "United States"; capitals only ("us" is a pronoun).
const US_PLACE = /(?<![A-Za-z])(US|USA|U\.S\.A?|United States|North America)(?![A-Za-z])/;
const NOT_US = /\b(not|outside|except|excluding|non|other than|anywhere but)\W+(the\s+)?(US|USA|U\.S\.A?|United States)(?![A-Za-z])/i;
const placeText = job => job.provider === 'hn' && US_PLACE.test(job.location) && !NOT_US.test(job.location) ? `${job.location}; United States` : job.location;
// review: a Hacker News post that passes every rule except that it posts no pay. It is never eligible, so nothing
// applies or shares it automatically; the person reads the post and decides.
export function assess(job, policy, now = Date.now(), companies = {}) {
  validatePolicy(policy);
  const reasons = [];
  const text = `${job.title}\n${job.description}`.toLowerCase();
  if (!Number.isFinite(job.fetchedAt) || now - job.fetchedAt > 86400000 || job.fetchedAt > now + 300000) reasons.push('Listing must be refreshed');
  if (!matcher.salaryMeets(job.salaryMin ?? NaN, policy.minAnnual) || job.currency !== policy.currency) reasons.push(NO_PAY);
  if (job.provider === 'hn') {
    const ago = now - job.postedAt; // a missing or future date (an imported file can say anything) is unknown, not fresh
    if (!Number.isFinite(job.postedAt) || ago < -300000) reasons.push('Posted date unknown');
    else if (ago > STALE_DAYS * 86400000) reasons.push(`Posted over ${STALE_DAYS} days ago`);
  }
  // Optional "hide postings older than N days" (off unless set). Only a date the employer's API supplied counts, so a
  // listing with no known date is never hidden by it.
  if (policy.maxAgeDays !== undefined) {
    const posted = job.listedAt ?? job.postedAt;
    if (Number.isFinite(posted) && now - posted > policy.maxAgeDays * 86400000) reasons.push(`Posted over ${policy.maxAgeDays} days ago`);
  }
  if (!policy.titleTerms.some(x => matcher.contains(job.title.toLowerCase(), x.toLowerCase()))) reasons.push('Role does not match');
  if (!policy.requiredTerms.every(x => matcher.contains(text, x.toLowerCase()))) reasons.push('Qualification keywords missing');
  if (policy.excludedTerms.some(x => matcher.contains(text, x.toLowerCase()))) reasons.push('Excluded terms present');
  if (policy.remoteOnly && !job.remote) reasons.push('Remote work not confirmed');
  if (policy.locations.length && !policy.locations.some(x => matcher.contains(placeText(job).toLowerCase(), x.toLowerCase()))) reasons.push('Location does not match');
  const outcome = () => ({eligible: reasons.length === 0, reasons, review: job.provider === 'hn' && job.salaryMin == null && reasons.length === 1 && reasons[0] === NO_PAY});
  if (policy.impact === undefined) return outcome();
  const impact = assessImpact(job, policy.impact, companies);
  reasons.push(...impactReasons(impact, policy.impact));
  return {...outcome(), impact};
}
export function publicJob(job) {
  // Explicit allowlist: profiles, resumes, answers and application history never enter a public event.
  return Object.fromEntries(['version','id','provider','board','postingId','title','company','location','remote','description','salaryMin','salaryMax','currency','url','applyUrl','fetchedAt','contact','postedAt','lowConfidence','payUnread'].map(k => [k, job[k]]));
}
export function parsePublicJob(raw) {
  if (!raw || raw.version !== 1 || !Object.hasOwn(API, raw.provider ?? '')) throw new Error('Unsupported listing');
  boardURL(raw.board, raw.provider);
  if (typeof raw.postingId !== 'string' || !POSTING_ID[raw.provider].test(raw.postingId) || raw.id !== `${raw.provider}:${raw.board}:${raw.postingId}`) throw new Error('Invalid listing identity');
  for (const key of ['title','description','location','company']) if (typeof raw[key] !== 'string' || raw[key].length > 50000) throw new Error('Invalid listing text');
  if (typeof raw.remote !== 'boolean' || !Number.isFinite(raw.fetchedAt)) throw new Error('Invalid listing metadata');
  for (const key of ['salaryMin','salaryMax']) if (raw[key] !== null && (!Number.isFinite(raw[key]) || raw[key] <= 0)) throw new Error('Invalid pay');
  if (raw.currency !== null && !/^[A-Z]{3}$/.test(raw.currency)) throw new Error('Invalid currency');
  const clean = publicJob(raw);
  if (raw.provider === 'hn') {
    if (raw.contact != null && (typeof raw.contact !== 'string' || raw.contact.length > 300)) throw new Error('Invalid contact');
    if (raw.postedAt != null && !Number.isFinite(raw.postedAt)) throw new Error('Invalid posted time');
    if (typeof raw.lowConfidence !== 'boolean') throw new Error('Invalid listing metadata');
    clean.payUnread = raw.payUnread === true;
  } else for (const key of ['contact', 'postedAt', 'lowConfidence', 'payUnread']) delete clean[key]; // only HN posts carry these
  [clean.url, clean.applyUrl] = PAGES[raw.provider](raw.board, raw.postingId);
  return clean;
}
