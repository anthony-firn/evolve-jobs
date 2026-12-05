import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseMonth, commentText, headerPay, parseComment, discoverHN} from '../src/hn.js';
import {assess, parsePublicJob, publicJob, REVIEW_GROUP} from '../src/core.js';
import {fileURLToPath} from 'node:url';
import {apply} from '../src/worker.js';

// Every post below is invented for these tests; none is a real person's or company's post.
const now = Date.now();
let seq = 100;
const post = (text, patch = {}) => ({id: ++seq, type: 'comment', time: 1796000000, text, ...patch});
const parse = (text, patch) => parseComment(900, post(text, patch), now);
const policy = {minAnnual: 120000, currency: 'USD', titleTerms: ['engineer'], requiredTerms: ['test'], excludedTerms: [], locations: [], remoteOnly: true};

test('months: YYYY-MM or latest, nothing else', () => {
  assert.equal(parseMonth('2026-12'), 'December 2026');
  assert.equal(parseMonth(''), null);
  assert.equal(parseMonth('latest'), null);
  for (const bad of ['2026-13', 'Dec 2026', '2026-1', '12-2026']) assert.throws(() => parseMonth(bad), bad);
});

test('comment HTML becomes plain text: entities decoded once, tags dropped, real link addresses kept', () => {
  const text = commentText('Acme &amp; Co | Dev<p>Apply <a href="https:&#x2F;&#x2F;example.test&#x2F;jobs?x=1&amp;y=2" rel="nofollow">https:&#x2F;&#x2F;example.test&#x2F;j...</a><p>&lt;script&gt;alert(1)&lt;&#x2F;script&gt; <b>bold</b>');
  assert.equal(text, 'Acme & Co | Dev\nApply https://example.test/jobs?x=1&y=2\n<script>alert(1)</script> bold');
});

test('pay: one annual range in one stated currency, otherwise unknown', () => {
  const pay = h => {const p = headerPay(h); return [p.salaryMin, p.salaryMax, p.currency];};
  assert.deepEqual(pay('A | Engineer | $150k–$190k'), [150000, 190000, 'USD']);
  assert.deepEqual(pay('A | Engineer | $150,000 - $190,000 USD + equity'), [150000, 190000, 'USD']);
  assert.deepEqual(pay('A | Engineer | €80k–€95k'), [80000, 95000, 'EUR']);
  assert.deepEqual(pay('A | Engineer | £60-80k base'), [60000, 80000, 'GBP']);
  assert.deepEqual(pay('A | Engineer | 150-190k USD + equity'), [150000, 190000, 'USD']);
  assert.deepEqual(pay('A | Engineer | CAD $100k-$125k'), [100000, 125000, 'CAD']);
  assert.deepEqual(pay('A | Engineer | $180k-$250k base + bonus, OTE up to $300k'), [180000, 250000, 'USD']);
  assert.deepEqual(pay('A | Engineer | €100–140k + 0.5–1% equity'), [100000, 140000, 'EUR']);
  const unknown = [null, null, null];
  assert.deepEqual(pay('A | Engineer | 150-190k + equity'), unknown, 'no currency stated');
  assert.deepEqual(pay('A | Engineer | €80k'), unknown, 'a single figure is not a range');
  assert.deepEqual(pay('A | Engineer | up to $300k'), unknown);
  assert.deepEqual(pay('A | Engineer | $90-120/hr'), unknown, 'hourly is never annualized');
  assert.deepEqual(pay('A | Engineer | $8,000-$10,000/month'), unknown);
  assert.deepEqual(pay('A | Engineer | $20/hr US | USD 1,500/month India'), unknown);
  assert.deepEqual(pay('A | Engineer | $150k-$190k CAD or USD'), unknown, 'two currencies');
  assert.deepEqual(pay('A | Engineer | $150k-$190k | Manager | $180k-$220k'), unknown, 'ranges for different roles');
  assert.deepEqual(pay('A | Engineer | $150k-$190k | Toronto: CA$170k-$240k'), unknown, 'regional ranges');
  assert.deepEqual(pay('A | Engineer | $150k-$190k | Canada'), [150000, 190000, 'USD'], 'dollar is stated for this range');
  assert.deepEqual(pay('A | Engineer | $150k-$190k total compensation'), unknown, 'total comp includes more than base');
  assert.deepEqual(pay('A | Engineer | $100-150'), unknown, 'too small to be a salary');
  assert.deepEqual(pay('A | Engineer | raised $20-30M'), unknown);
  assert.deepEqual(pay('A | Engineer | ₹20-30 LPA'), unknown, 'unsupported currency');
});

test('pipe header: company, several roles, place, remote, pay, link, time', () => {
  const j = parse('Acme Test | Backend Engineer, Staff Engineer | REMOTE (US) | Full-time | $150k–$190k + equity<p>Details &amp; apply at <a href="https://example.test/careers">example</a> or jobs@example.test');
  assert.equal(j.id, `hn:900:${j.postingId}`);
  assert.equal(j.company, 'Acme Test');
  assert.equal(j.title, 'Backend Engineer, Staff Engineer');
  assert.equal(j.location, 'REMOTE (US)');
  assert.equal(j.remote, true);
  assert.deepEqual([j.salaryMin, j.salaryMax, j.currency], [150000, 190000, 'USD']);
  assert.equal(j.contact, 'https://example.test/careers');
  assert.equal(j.url, `https://news.ycombinator.com/item?id=${j.postingId}`);
  assert.equal(j.postedAt, 1796000000000);
  assert.match(j.description, /Details & apply at https:\/\/example\.test\/careers or jobs@example\.test/);
  assert.equal(j.lowConfidence, false);
  assert.deepEqual(parsePublicJob(JSON.parse(JSON.stringify(publicJob(j)))), publicJob(j));
});

test('remote is only claimed when a place segment says so without on-site or hybrid', () => {
  const remote = h => parse(`${h}<p>text`).remote;
  assert.equal(remote('Acme Test | Engineer | REMOTE (US) | Full-time'), true);
  assert.equal(remote('Acme Test | Engineer | Remote, US only except CA | Full-time'), true);
  assert.equal(remote('Acme Test | Engineer | ONSITE / REMOTE (US) | Full-time'), false);
  assert.equal(remote('Acme Test | Engineer | Austin, TX | no remote | Full-time'), false);
  assert.equal(remote('Acme Test | Engineer | Boston, MA | HYBRID | Full-time'), false);
});

test('multi-role posts, different currencies and unusual headers', () => {
  const multi = parse('Acme Test | Roles: Backend Engineer, Data Engineer | Berlin | €80k–€95k | https://example.test');
  assert.equal(multi.title, 'Backend Engineer, Data Engineer');
  assert.equal(multi.currency, 'EUR');
  const mixed = parse('Acme Test | Engineer (US), Engineer (UK) | Remote | $150k–$180k | £90k–£110k');
  assert.equal(mixed.salaryMin, null, 'two ranges in two currencies are not guessed between');
  const urlFirst = parse('https://www.example.test | Engineer | Remote | Full-time');
  assert.equal(urlFirst.company, 'example.test');
  const noRole = parse('Acme Test | Remote (EU) | Full time | $120k USD');
  assert.equal(noRole.title, 'Role not stated in post header');
});

test('non-postings are kept but flagged, with nothing structured read from them', () => {
  const chatter = parse('Is anyone else seeing fewer postings that mention $150k-$190k?<p>Just wondering.');
  assert.equal(chatter.lowConfidence, true);
  assert.equal(chatter.salaryMin, null);
  assert.equal(chatter.remote, false);
  assert.equal(chatter.location, '');
  assert.equal(parse('x', {dead: true}), null);
  assert.equal(parse(null), null);
  assert.equal(parseComment(900, {id: 5, text: '<p>'}, now), null);
});

test('no posted pay goes to the review group but is never eligible; pay below the floor is not review', () => {
  const noPay = parse('Acme Test | Backend Engineer | REMOTE (US) | Full-time<p>test');
  const result = assess(noPay, policy, now);
  assert.equal(result.eligible, false);
  assert.equal(result.review, true);
  assert.match(REVIEW_GROUP, /needs review \(no posted pay\)/);
  const withPay = assess(parse('Acme Test | Backend Engineer | REMOTE (US) | $150k-$190k<p>test'), policy, now);
  assert.deepEqual([withPay.eligible, withPay.review], [true, false]);
  const low = assess(parse('Acme Test | Backend Engineer | REMOTE (US) | $60k-$70k<p>test'), policy, now);
  assert.deepEqual([low.eligible, low.review], [false, false]);
  const wrongRole = assess(parse('Acme Test | Designer | REMOTE (US) | Full-time<p>test'), policy, now);
  assert.deepEqual([wrongRole.eligible, wrongRole.review], [false, false], 'another rule also fails');
  const onsite = assess(parse('Acme Test | Backend Engineer | Austin, TX | Full-time<p>test'), policy, now);
  assert.equal(onsite.review, false);
});

test('Hacker News listings never reach an application form', async () => {
  const job = parse('Acme Test | Backend Engineer | REMOTE (US) | $150k-$190k<p>test');
  const config = {automation: {enabled: true, employers: ['900'], maxPerDay: 3, confirmTruthfulProfile: true},
    profile: {name: 'Test Person', email: 'test@example.com', resume: fileURLToPath(import.meta.url)}, policy};
  const ledger = {reserve() {throw new Error('must not reserve');}, status() {}};
  await assert.rejects(() => apply(job, config, ledger, () => {throw new Error('must not launch');}), /Lever forms only/);
});

test('discovery finds the month, reads every top-level comment and never touches the network in tests', async () => {
  const calls = [];
  const items = {900: {id: 900, kids: [1, 2, 3, 4]},
    1: post('Acme Test | Engineer | Remote | $150k-$190k', {id: 1}),
    2: {id: 2, type: 'comment', deleted: true},
    3: post('Beta Test | Engineer | Remote | Full-time', {id: 3, dead: true}),
    4: post('Gamma Test | Engineer | Remote | Full-time', {id: 4})};
  const request = async url => {
    calls.push(url);
    if (url.startsWith('https://hn.algolia.com/api/v1/search_by_date')) {
      assert.match(url, /tags=story,author_whoishiring/);
      return {ok: true, json: async () => ({hits: [
        {objectID: '901', title: 'Ask HN: Who wants to be hired? (December 2026)'},
        {objectID: '900', title: 'Ask HN: Who is hiring? (December 2026)'},
        {objectID: '800', title: 'Ask HN: Who is hiring? (November 2026)'}]})};
    }
    const id = Number(/item\/(\d+)\.json$/.exec(url)?.[1]);
    return items[id] ? {ok: true, json: async () => items[id]} : {ok: false, status: 404};
  };
  const progress = [];
  const {title, comments, failed, jobs} = await discoverHN('2026-12', request, (n, total) => progress.push([n, total]));
  assert.equal(title, 'Ask HN: Who is hiring? (December 2026)');
  assert.deepEqual([comments, failed, jobs.map(j => j.company)], [4, 0, ['Acme Test', 'Gamma Test']]);
  assert.deepEqual(progress.at(-1), [4, 4]);
  assert.ok(calls.every(u => u.startsWith('https://hn.algolia.com/') || u.startsWith('https://hacker-news.firebaseio.com/')));
  assert.equal((await discoverHN('', request)).title, 'Ask HN: Who is hiring? (December 2026)');
  await assert.rejects(() => discoverHN('2025-01', request), /No "Who is hiring\?" thread found for January 2025/);
  await assert.rejects(() => discoverHN('2026-12', async () => ({ok: false, status: 503})), /HTTP 503/);
});
