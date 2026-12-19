import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, writeFileSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {normalizeGreenhouse, normalizeAshby, parsePublicJob, publicJob, assess, validatePolicy} from '../src/core.js';
import {textPayTiers, effectivePay} from '../src/pay.js';
import {rank} from '../src/impact.js';
import {generateSecretKey} from 'nostr-tools';
import {makeEvent, readEvent} from '../src/network.js';
import {loadConfig, Ledger} from '../src/worker.js';

const now = Date.now();
const iso = days => new Date(now - days * 86400000).toISOString();
// Wording copied from live Greenhouse postings (December 2026).
const AFFIRM = 'Pay Grade - SF05\nUSA base pay range (CA, WA, NY, NJ, CT) per year: $ 195,000 - $ 255,000\nUSA base pay range (all other U.S. states) per year: $ 172,000 - $ 230,000\nPlease note this range is for base pay.';
const GRAFANA = 'In the United States, the Base compensation range for this role is USD $ 167,143 - $200,572. Actual compensation may vary.';
const policy = {minAnnual: 150000, currency: 'USD', titleTerms: ['engineer'], requiredTerms: ['experience'], excludedTerms: [], remoteOnly: true, locations: [], payRegions: ['CA'], country: 'US'};
const gh = (id, patch = {}) => ({id, title: 'Staff Software Engineer', company_name: 'Acme Corp', location: {name: 'Remote - USA'}, first_published: iso(10), updated_at: iso(2), content: 'experience required', pay_input_ranges: [], ...patch});
const job = (patch = {}, post = {}) => ({...normalizeGreenhouse('acme', gh(1, post), now), ...patch});

test('pay written in the description is read, labelled by its line, and says where it came from', () => {
  const tiers = textPayTiers(AFFIRM);
  assert.deepEqual(tiers.map(t => [t.min, t.max, t.currency, t.kind]), [[195000, 255000, 'USD', 'base'], [172000, 230000, 'USD', 'base']]);
  assert.match(tiers[0].label, /\(CA, WA, NY, NJ, CT\)/);
  assert.deepEqual(textPayTiers(GRAFANA).map(t => [t.min, t.max]), [[167143, 200572]]);
  assert.deepEqual(textPayTiers('This role\'s annual base salary range is $235k–$317k, plus RSUs.').map(t => [t.min, t.max]), [[235000, 317000]]);
  assert.deepEqual(textPayTiers('Pay range: $160K - $200K').map(t => [t.min, t.max]), [[160000, 200000]]);
  assert.deepEqual(textPayTiers('Compensation\n- Zone A: $187,500 - 225,000\n- Zone B: $176,700 - 212,000').map(t => [t.min, t.max]), [[187500, 225000], [176700, 212000]]);
  const j = job({}, {content: GRAFANA});
  assert.deepEqual([j.salaryMin, j.salaryMax, j.currency, j.payTiers[0].source], [167143, 200572, 'USD', 'description']);
});

test('OTE, bonus, equity, hourly and non-US-dollar text is never read as USD base pay', () => {
  const ote = textPayTiers('The OTE salary range for candidates in the Bay Area is $279,000-$333,250. Actual base pay will vary.');
  assert.deepEqual(ote.map(t => [t.kind, t.min]), [['ote', 279000]]);
  assert.equal(textPayTiers('The expected OTE range for this role is $172,890 - $192,100.')[0].kind, 'ote');
  const j = job({}, {content: 'experience. The OTE range for this role is $172,890 - $192,100.'});
  assert.deepEqual([j.salaryMin, j.payTiers[0].kind], [null, 'ote']);
  assert.match(effectivePay(j, policy).note, /on-target earnings only/);
  assert.equal(assess(j, policy, now).review, true); // pay not read as base: review, never eligible
  for (const text of ['Annual bonus target: $20,000 - $30,000', 'Equity grant of $100,000 - $200,000', 'Contract rate $80 - $120 per hour', 'Salary range $9,000 - $12,000 per month', 'Your budget is $5,000 - $6,000']) assert.deepEqual(textPayTiers(text), [], text);
  assert.equal(textPayTiers('Base salary range in Canada: $140,000 - $170,000')[0].currency, 'CAD');
  assert.equal(textPayTiers('Base salary: CAD $140,000 - $170,000')[0].currency, 'CAD');
});

test('API pay beats description pay; the description is read only when the API has none', () => {
  const api = job({}, {content: 'Base salary range $100,000 - $110,000', pay_input_ranges: [{min_cents: 19000000, max_cents: 25000000, currency_type: 'USD', title: 'Base Salary Range', blurb: ''}]});
  assert.deepEqual([api.salaryMin, api.payTiers.map(t => t.source)], [190000, ['api']]);
});

// Shape of a live Ashby "Multiple Ranges" posting (trimmed).
const clickhouse = () => normalizeAshby('clickhouse', {id: '8d7ef0a5-1111-4222-8333-944455556666', title: 'Senior Full Stack Software Engineer', location: 'United States', isListed: true, workplaceType: 'Remote', publishedAt: '2026-10-06T19:40:21.969+00:00', descriptionPlain: 'experience',
  compensation: {compensationTiers: [
    {title: 'US Premium (SF, NYC, Sea, LA)', components: [{compensationType: 'EquityCashValue', interval: '1 YEAR'}, {compensationType: 'Salary', interval: '1 YEAR', currencyCode: 'USD', minValue: 190000, maxValue: 250000}]},
    {title: 'All other US locations', components: [{compensationType: 'Salary', interval: '1 YEAR', currencyCode: 'USD', minValue: 170000, maxValue: 220000}, {compensationType: 'EquityCashValue', interval: '1 YEAR'}]}]}}, Date.parse('2026-12-05T12:00:00Z'));

test('multi-tier pay keeps every tier; a tier naming your region wins, otherwise the lowest tier with a note', () => {
  const ch = clickhouse();
  assert.deepEqual(ch.payTiers.map(t => [t.label, t.min]), [['US Premium (SF, NYC, Sea, LA)', 190000], ['All other US locations', 170000]]);
  const none = effectivePay(ch, {currency: 'USD', payRegions: ['TX']});
  assert.deepEqual([none.tier, none.min, none.max], ['All other US locations', 170000, 220000]);
  assert.match(none.note, /no tier names your region; lowest USD tier used/);
  const la = effectivePay(ch, {currency: 'USD', payRegions: ['LA', 'NYC']});
  assert.deepEqual([la.tier, la.min], ['US Premium (SF, NYC, Sea, LA)', 190000]);
  const affirm = effectivePay(job({}, {content: AFFIRM}), {currency: 'USD', payRegions: ['CA']});
  assert.deepEqual([affirm.min, affirm.max, affirm.source], [195000, 255000, 'description']);
  assert.match(affirm.tier, /\(CA, WA, NY, NJ, CT\)/);
  assert.equal(effectivePay(job({}, {content: AFFIRM}), {currency: 'USD'}).min, 172000);
  const ca = effectivePay(ch, {currency: 'USD', payRegions: ['CA']}); // a state never implies its metros
  assert.deepEqual([ca.tier, ca.min], ['All other US locations', 170000]);
  assert.match(ca.note, /no tier names your region/);
  assert.equal(effectivePay(ch, {currency: 'USD', payRegions: ['CA', 'SF Bay Area']}).tier, 'US Premium (SF, NYC, Sea, LA)');
  assert.equal(effectivePay(ch, {currency: 'USD', payRegions: ['Los Angeles']}).min, 190000);
  assert.equal(assess(ch, {...policy, payRegions: ['TX'], minAnnual: 175000}, Date.parse('2026-12-05T12:00:00Z')).eligible, false); // the 170K tier applies, not the 190K one
});

test('other currencies are never compared with the target, and never rank above it', () => {
  const krw = job({payTiers: [{label: '', min: 272500000, max: 300000000, currency: 'KRW', kind: 'base', source: 'api'}], salaryMin: 272500000, salaryMax: 300000000, currency: 'KRW', title: 'Forward Deployed Engineer (Korea)', board: 'cohere'});
  const usd = job({payTiers: [{label: '', min: 160000, max: 200000, currency: 'USD', kind: 'base', source: 'api'}], salaryMin: 160000, salaryMax: 200000, currency: 'USD'});
  const result = assess(krw, policy, now);
  assert.equal(result.eligible, false);
  assert.match(result.reasons.join(), /Pay is in another currency \(pay in KRW, not compared with USD\)/);
  assert.equal(result.review, false);
  const mixed = job({payTiers: [{label: 'Canada', min: 200000, max: 250000, currency: 'CAD', kind: 'base', source: 'api'}, {label: 'US', min: 160000, max: 200000, currency: 'USD', kind: 'base', source: 'api'}]});
  assert.deepEqual([effectivePay(mixed, policy).min, effectivePay(mixed, policy).currency], [160000, 'USD']);
  const rows = rank([krw, usd], {}, {}, policy);
  assert.deepEqual(rows.map(r => r.pay), [180000, null]);
});

test('every listing keeps its posted date; relay copies keep it; maxAgeDays hides old board listings', () => {
  const old = job({}, {first_published: iso(400)});
  const copy = parsePublicJob(JSON.parse(JSON.stringify(publicJob({...old, payTiers: [{label: 'x', min: 160000, max: 170000, currency: 'USD', kind: 'base', source: 'api'}]}))));
  assert.deepEqual([copy.listedField, copy.listedAt], ['first_published', old.listedAt]);
  assert.equal(copy.payTiers[0].min, 160000);
  const withPay = {...copy, salaryMin: 160000, salaryMax: 170000, currency: 'USD'};
  assert.match(assess(withPay, {...policy, maxAgeDays: 90}, now).reasons.join(), /Posted over 90 days ago/);
  assert.equal(assess(withPay, policy, now).eligible, true);
  assert.equal(parsePublicJob({...publicJob(old), listedAt: now + 9e9}).listedAt, null); // a future date is unknown
  assert.equal(parsePublicJob({...publicJob(old), listedField: 'madeUp'}).listedAt, null);
});

test('titles match whole words and phrases, with an exclude list; the US rule checks the location', () => {
  const t = title => assess({...job({salaryMin: 160000, salaryMax: 170000, currency: 'USD', payTiers: []}), title}, {...policy, excludedTitleTerms: ['developer relations', 'counsel']}, now);
  assert.equal(t('Staff Software Engineer').eligible, true);
  assert.equal(t('Software Engineers').eligible, false); // plural needs "engineer*"
  for (const title of ['Sr. Counsel - Product, Engineering & AI', 'Senior Director, Solutions Engineering', 'Developer Relations Engineer']) assert.match(t(title).reasons.join(), /Role does not match/, title);
  assert.equal(assess({...job({salaryMin: 160000, salaryMax: 170000, currency: 'USD', payTiers: []}), title: 'Software Engineers'}, {...policy, titleTerms: ['engineer*']}, now).eligible, true);
  const where = location => assess({...job({salaryMin: 160000, salaryMax: 170000, currency: 'USD', payTiers: []}), location}, policy, now).reasons.join();
  for (const location of ['Japan', 'Netherlands; Germany', 'Remote - Canada', 'Remote, EMEA']) assert.match(where(location), /outside the United States/, location);
  for (const location of ['Remote - USA', 'Texas', 'United States; Canada', 'Remote', 'Remote (US or Canada)']) assert.doesNotMatch(where(location), /outside the United States/, location);
  assert.doesNotMatch(where('Japan').replace(/outside the United States/, ''), /outside/);
});

test('policy errors name the rule that is wrong; loadConfig only reads', () => {
  const base = {...policy, locations: []};
  assert.throws(() => validatePolicy({...base, requiredTerms: []}), /requiredTerms is empty/);
  assert.throws(() => validatePolicy({...base, titleTerms: []}), /titleTerms is empty/);
  assert.throws(() => validatePolicy({...base, remoteOnly: false}), /remoteOnly/);
  assert.throws(() => validatePolicy({...base, country: 'FR'}), /country/);
  const dir = mkdtempSync(join(tmpdir(), 'ej-'));
  writeFileSync(join(dir, 'c.json'), '{"policy":{}}');
  process.chdir(dir);
  assert.deepEqual(loadConfig('c.json'), {policy: {}});
  assert.equal(existsSync(join(dir, 'private')), false);
});

test('match prints company, title, link, pay tier and posted date; board listings without pay need review; country variants collapse', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ej-'));
  const mk = (id, patch) => publicJob({...normalizeGreenhouse('acme', gh(id, {...patch, content: 'experience required. ' + (patch.content || '')}), Date.now())});
  const jobs = [mk(11, {content: AFFIRM}), mk(12, {content: AFFIRM, location: {name: 'Remote - Canada'}, title: 'Staff Software Engineer | Canada'}), mk(13, {content: 'no pay here', title: 'Platform Engineer'}), mk(14, {content: AFFIRM, location: {name: 'Remote - USA'}, title: 'Staff Software Engineer | USA'})];
  writeFileSync(join(dir, 'jobs.json'), JSON.stringify(jobs));
  writeFileSync(join(dir, 'config.json'), JSON.stringify({policy}));
  const out = execFileSync('node', [join(import.meta.dirname, '../src/cli.js'), 'match', 'config.json', 'jobs.json'], {cwd: dir, encoding: 'utf8'}).trim().split('\n').map(JSON.parse);
  assert.equal(existsSync(join(dir, 'private')), false);
  const [first, review, canada] = out;
  assert.equal(first.eligible, true);
  assert.deepEqual([first.company, first.title, first.url, first.pay.min, first.pay.source], ['Acme Corp', 'Staff Software Engineer', 'https://job-boards.greenhouse.io/acme/jobs/11', 195000, 'description']);
  assert.match(first.pay.tier, /CA, WA/); assert.match(first.posted, /^\d{4}-\d\d-\d\d \(UTC\)$/); assert.equal(first.postedField, 'first_published');
  assert.deepEqual(first.variants.map(v => v.id), ['greenhouse:acme:14']); // the Canada copy differs in outcome, so it stays its own row
  assert.equal(out.length, 3);
  assert.match(canada.reasons.join(), /outside the United States/);
  assert.match(review.group, /needs review/);
  assert.equal(review.eligible, false);
});

test('a posting that says its range is OTE, and a "CAN" label, are not read as USD base pay', () => {
  const text = 'For sales roles, the range provided is the role’s On Target Earnings ("OTE") range, which includes the annual base pay and the sales incentive target.\nCAN base pay range per year: $136,350 - $203,850\nUSA base pay range per year: $150,000 - $190,000';
  assert.deepEqual(textPayTiers(text).map(t => [t.currency, t.kind]), [['CAD', 'ote'], ['USD', 'ote']]);
  assert.deepEqual(textPayTiers('CAN base pay range per year: $136,350 - $203,850').map(t => [t.currency, t.kind]), [['CAD', 'base']]);
});

test('review fixes: cents, unread amounts void the text pay, other dollars, OTE stops at the sentence end', () => {
  const read = text => textPayTiers(text).map(t => [t.min, t.max, t.currency, t.kind]);
  assert.deepEqual(read('Base pay range: $159,120.00-$198,900.00'), [[159120, 198900, 'USD', 'base']]);
  // Affirm's typo "$204,00": the other tier must not be shown as the only one
  assert.deepEqual(read('USA base pay range (CA, WA, NY, NJ, CT) per year: $ 230,000 - $ 290,000\nUSA base pay range (all other U.S. states) per year: $204,00 - $264,000'), []);
  // Twilio's "$218,9003": the third tier is unreadable, so none is reported
  assert.deepEqual(read('Zone A: base salary $175,120 - $195,000\nZone B: base salary $185,440 - $257,500\nZone C: base salary $218,9003 - $257,500'), []);
  assert.equal(read('Zone A: base salary $175,120 - $195,000\nZone B: base salary $185,440 - $257,500').length, 2);
  for (const c of ['CA$120,000 - 150,000', 'CA$120K-150K', 'C$120k - 180k', 'A$150,000 - $190,000', 'S$120k-180k', 'NZ$120k - 150k', 'HK$900k - 1,200k']) assert.deepEqual(read(`Salary range: ${c}`), [], c);
  assert.deepEqual(read('Salary range: US$120,000 - $150,000'), [[120000, 150000, 'USD', 'base']]);
  // Palantir: the next sentence mentions total compensation; the range is base
  assert.deepEqual(read('The estimated base salary range for this role is $135,000 - $200,000/year. Total compensation may also include RSUs and other benefits.'), [[135000, 200000, 'USD', 'base']]);
  assert.deepEqual(read('Base salary: $120,000 - $150,000. OTE: $240,000 - $300,000'), [[120000, 150000, 'USD', 'base'], [240000, 300000, 'USD', 'ote']]);
});

test('Greenhouse tier labels are plain text, not the blurb HTML', () => {
  const j = job({}, {pay_input_ranges: [{min_cents: 19000000, max_cents: 25000000, currency_type: 'USD', title: 'Annual Base Salary Range:', blurb: '&lt;p&gt;&lt;strong&gt;&lt;span style="font-size: 16px;"&gt;Pay Transparency Disclosure&lt;/span&gt;&lt;/strong&gt;&lt;/p&gt;'}]});
  assert.equal(j.payTiers[0].label, 'Annual Base Salary Range: - Pay Transparency Disclosure');
});

test('country US keeps US places that share a name with a foreign place; regions expand to state names and metros', () => {
  const where = location => assess({...job({salaryMin: 160000, salaryMax: 170000, currency: 'USD', payTiers: []}), location}, policy, now).reasons.join();
  for (const l of ['Albuquerque, New Mexico', 'Vancouver, WA', 'Ontario, CA', 'London, KY', 'Peru, IN', 'Berlin, NH', 'Toronto, OH']) assert.doesNotMatch(where(l), /outside/, l);
  for (const l of ['Toronto, ON', 'Berlin, DE', 'Mexico City', 'Vancouver, British Columbia']) assert.match(where(l), /outside/, l);
  const mk = rows => rows.map(([label, min, max]) => ({label, min, max, currency: 'USD', kind: 'base', source: 'api'}));
  const twilio = mk([['Based in New York, New Jersey, Washington State, or California (outside of the San Francisco Bay area)', 168480, 210600], ['Based in the San Francisco Bay area', 187200, 234000], ['All other US locations', 159120, 198900]]);
  assert.equal(effectivePay({payTiers: twilio}, {currency: 'USD', payRegions: ['CA']}).min, 168480); // "California" matches, the Bay Area tier does not
  assert.equal(effectivePay({payTiers: twilio}, {currency: 'USD', payRegions: ['California', 'SF Bay Area']}).min, 168480); // both match: the lower one
  assert.equal(effectivePay({payTiers: twilio}, {currency: 'USD', payRegions: ['SF Bay Area']}).min, 187200);
  const two = mk([['California - Bay Area', 200000, 250000], ['California - other', 180000, 230000], ['All other US', 150000, 200000]]);
  const amb = effectivePay({payTiers: two}, {currency: 'USD', payRegions: ['CA']});
  assert.deepEqual([amb.min, amb.tier], [180000, 'California - other']);
  assert.match(amb.note, /2 tiers name your region; the lowest used/);
  assert.equal(effectivePay({payTiers: two}, {currency: 'USD', payRegions: ['TX']}).min, 150000);
});

test('relay copies carry no dates; match output escapes C1 and bidi characters', () => {
  const j = {...parsePublicJob(publicJob(job({}, {}))), salaryMin: 160000, salaryMax: 170000, currency: 'USD'};
  assert.ok(j.listedAt);
  const read = readEvent(makeEvent(j, generateSecretKey()));
  assert.deepEqual([read.listedAt, read.listedField, read.updatedAt], [null, null, null]);
  const dir = mkdtempSync(join(tmpdir(), 'ej-'));
  writeFileSync(join(dir, 'jobs.json'), JSON.stringify([{...publicJob(job({}, {})), title: 'Staff Software Engineer \u009b31m\u202e'}]));
  writeFileSync(join(dir, 'config.json'), JSON.stringify({policy}));
  const out = execFileSync('node', [join(import.meta.dirname, '../src/cli.js'), 'match', 'config.json', 'jobs.json'], {cwd: dir, encoding: 'utf8'});
  assert.doesNotMatch(out, /[\u0080-\u009f\u202e]/);
  assert.match(out, /\\u009b31m\\u202e/);
  assert.equal(JSON.parse(out.trim().split('\n')[0]).title.includes('\u009b'), true);
});

test('state entries never pick metro tiers; dot thousands are read as thousands', () => {
  const mk = rows => rows.map(([label, min, max]) => ({label, min, max, currency: 'USD', kind: 'base', source: 'api'}));
  const pick = (rows, payRegions) => effectivePay({payTiers: mk(rows)}, {currency: 'USD', payRegions}).min;
  const click = [['US Premium (NYC, SF, LA, Seattle)', 190000, 250000], ['All other US locations', 170000, 220000]];
  for (const r of [['LA'], ['Louisiana']]) assert.equal(pick(click, r), 170000, r.join());
  const twilio = [['Based in New York (within the New York City area), New Jersey, Washington State (within the Seattle area), or California (outside of the San Francisco Bay area)', 140720, 175000],
    ['Based in New York (outside of the New York City area), Massachusetts, Washington State (outside of the Seattle area), or Colorado', 126640, 158000], ['All other US locations', 120000, 150000]];
  for (const r of [['NY'], ['WA']]) assert.equal(pick(twilio, r), 126640, r.join());
  assert.equal(pick([['Premuim US Locations (Los Angles, New York, Washington)', 190000, 250000], ['All other US locations', 170000, 220000]], ['NY']), 170000);
  assert.equal(pick([['Premium Locations (Los Angeles CA, Washington DC)', 190000, 250000], ['All other US locations', 170000, 220000]], ['CA']), 170000);
  assert.equal(pick([['Premium (SF, NYC, Sea, LA)', 190000, 250000], ['All other US', 170000, 220000]], ['CA', 'SF Bay Area']), 190000);
  assert.equal(pick([['Tier 1 (NYC, SF)', 190000, 250000], ['All other US', 170000, 220000]], ['NYC']), 190000);
  assert.equal(pick([['Premium (Los Angeles, SF)', 190000, 250000], ['All other US', 170000, 220000]], ['Los Angeles']), 190000);
  assert.equal(pick([['USA base pay range (CA, WA, NY, NJ, CT)', 195000, 255000], ['all other U.S. states', 172000, 230000]], ['CA']), 195000);
  // Twilio 8410798: "$140.400- $175.000" is 140,400; the unread tier makes the text pay unknown
  assert.deepEqual(textPayTiers('Bay Area: base salary $156,000 - $195,000\nCalifornia (outside of the San Francisco Bay Area): $140.400- $175.000'), []);
  assert.deepEqual(textPayTiers('Base salary: $150,000.00 - $200,000.00').map(t => t.min), [150000]);
});

test('history output escapes C1 and bidi characters from ledger notes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ej-'));
  const ledger = new Ledger(join(dir, 'private/applications.sqlite'));
  ledger.reserve('lever:x:1', 3);
  ledger.status('lever:x:1', 'needs-review', 'Unanswered field: \u009b31m\u202e');
  ledger.close();
  const out = execFileSync('node', [join(import.meta.dirname, '../src/cli.js'), 'history'], {cwd: dir, encoding: 'utf8'});
  assert.doesNotMatch(out, /[\u0080-\u009f\u202e]/);
  assert.match(out, /\\u009b31m\\u202e/);
});
