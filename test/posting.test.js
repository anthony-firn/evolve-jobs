import {test} from 'node:test';
import assert from 'node:assert/strict';
import {apiDate, discover, assess, parsePublicJob, publicJob, validatePolicy} from '../src/core.js';
import {parsePostingURL, checkPosting, checkLines, formatDate} from '../src/posting.js';

const NOW = Date.parse('2026-12-05T12:00:00Z');
const day = n => NOW - n * 86400000;
const iso = n => new Date(day(n)).toISOString();
const fake = body => async () => ({ok: true, json: async () => body});
// Shapes copied from live responses (Dec 2026): Lever createdAt is epoch ms; Greenhouse first_published/updated_at are
// ISO with an offset; Ashby publishedAt is ISO and its public API has no update date.
const lever = (id, text, createdAt, extra = {}) => ({id, text, createdAt, categories: {location: 'Remote - US'}, workplaceType: 'remote', descriptionPlain: 'x', hostedUrl: 'https://evil.test/x', ...extra});
const gh = (id, title, first, updated, extra = {}) => ({id, title, first_published: first, updated_at: updated, location: {name: 'Remote - USA'}, offices: [], content: 'text', company_name: 'Acme', pay_input_ranges: [], ...extra});
const ab = (id, title, publishedAt, extra = {}) => ({id, title, location: 'Americas', isListed: true, isRemote: true, workplaceType: 'Remote', publishedAt, descriptionPlain: 'x', secondaryLocations: [], ...extra});
const UUID1 = 'df2fe05d-1111-4222-8333-944455556666', UUID2 = 'df2fe05d-1111-4222-8333-944455557777';

test('dates come only from the API fields, with the field name; bad or future dates are unknown', () => {
  assert.deepEqual(apiDate(day(10), 'createdAt', NOW), {at: day(10), field: 'createdAt'});
  assert.equal(apiDate('2026-09-30T10:41:35-04:00', 'first_published', NOW).at, Date.parse('2026-09-30T14:41:35Z'));
  for (const bad of [undefined, null, '', 'yesterday', '2026-13-45', 0, -5, NaN, {}, day(-2)]) assert.equal(apiDate(bad, 'x', NOW), null, String(bad));
});

test('normalizers keep each provider\'s posting dates and field names; relay copies keep the date and its field name', () => {
  const rows = [
    ['lever', 'createdAt', null, [lever('abc-1', 'Engineer', day(120))]],
    ['greenhouse', 'first_published', 'updated_at', {jobs: [gh(11, 'Engineer', iso(200), iso(3))]}],
    ['ashby', 'publishedAt', null, {jobs: [ab(UUID1, 'Engineer', iso(30), {updatedAt: iso(1)})]}],
  ];
  return Promise.all(rows.map(async ([provider, field, upd, body]) => {
    const [j] = await discover(`${provider}:acme`, fake(body));
    assert.equal(j.listedField, field);
    assert.ok(Number.isFinite(j.listedAt));
    assert.equal(j.updatedField, upd); // Ashby: the API has no update date, so a stray updatedAt is not read
    assert.equal(j.updatedAt == null, upd === null);
    const copy = parsePublicJob(publicJob(j));
    assert.deepEqual([copy.listedAt, copy.listedField, copy.updatedAt], [j.listedAt, field, j.updatedAt]);
  }));
});

test('URL parsing accepts the four posting link shapes and rejects everything else clearly', () => {
  assert.deepEqual(parsePostingURL('https://jobs.lever.co/acme/abc-123?lever-source=x'), {provider: 'lever', board: 'acme', id: 'abc-123'});
  assert.deepEqual(parsePostingURL('https://jobs.lever.co/acme/abc-123/apply'), {provider: 'lever', board: 'acme', id: 'abc-123'});
  assert.deepEqual(parsePostingURL(' https://boards.greenhouse.io/acme/jobs/4726569006 '), {provider: 'greenhouse', board: 'acme', id: '4726569006'});
  assert.deepEqual(parsePostingURL('https://job-boards.greenhouse.io/acme/jobs/4726569006#app'), {provider: 'greenhouse', board: 'acme', id: '4726569006'});
  assert.deepEqual(parsePostingURL(`https://jobs.ashbyhq.com/acme/${UUID1}`), {provider: 'ashby', board: 'acme', id: UUID1});
  assert.deepEqual(parsePostingURL(`https://jobs.ashbyhq.com/acme/${UUID1}/application`), {provider: 'ashby', board: 'acme', id: UUID1});
  for (const bad of ['', 'acme', 'http://jobs.lever.co/acme/abc', 'https://jobs.lever.co/acme', 'https://jobs.eu.lever.co/acme/abc', 'https://evil.test/jobs.lever.co/acme/abc',
    'https://jobs.lever.co.evil.test/acme/abc', 'https://u:p@jobs.lever.co/acme/abc', 'https://jobs.lever.co:8443/acme/abc', 'https://boards.greenhouse.io/acme', 'https://boards.greenhouse.io/acme/jobs/abc',
    'https://boards.greenhouse.io/embed/job_app?for=acme&token=1', 'https://jobs.ashbyhq.com/acme/not-a-uuid', 'https://www.linkedin.com/jobs/view/123', 'https://acme.com/careers?gh_jid=123', 'https://jobs.lever.co/a%2Fb/abc'])
    assert.throws(() => parsePostingURL(bad), /link|supported|Paste|needs|invalid/i, bad);
});

test('Lever: live posting reports age, pay, remote and same-title openings; flags are factual', async () => {
  const board = [lever('abc-1', 'Backend Engineer', day(120), {salaryRange: {min: 150000, max: 180000, currency: 'USD', interval: 'per-year-salary'}}),
    lever('abc-2', ' backend  engineer ', day(5)), lever('abc-3', 'Designer', day(5))];
  const r = await checkPosting('https://jobs.lever.co/acme/abc-1', fake(board), NOW);
  assert.equal(r.live, true);
  assert.equal(r.posted.days, 120);
  assert.equal(r.posted.field, 'createdAt');
  assert.equal(r.updated, null);
  assert.equal(r.sameTitle, 1);
  assert.equal(r.listing.salaryMin, 150000);
  assert.match(r.flags[0], /^Open 90\+ days: posted 120 days ago \(createdAt\)/);
  assert.match(r.flags[1], /^1 other open posting has the same title and location/);
  assert.equal(r.flags.length, 2);
  assert.ok(!r.flags.some(f => /No posted pay/.test(f)));
  const text = checkLines(r).join('\n');
  assert.match(text, /Posted: 2026-08-07 \(UTC\), 120 days ago \[createdAt\] Lever createdAt/);
  assert.match(text, /Updated: not given/);
  assert.doesNotMatch(text, /evil\.test/);
  assert.match(text, /https:\/\/jobs\.lever\.co\/acme\/abc-1/);
});

test('Greenhouse: updated recently but posted long ago; no pay flag; wording is not legal advice', async () => {
  const board = {jobs: [gh(4726569006, 'Data Scientist', iso(200), iso(3))]};
  const r = await checkPosting('https://job-boards.greenhouse.io/acme/jobs/4726569006', fake(board), NOW);
  assert.equal(r.posted.field, 'first_published');
  assert.equal(r.updated.field, 'updated_at');
  assert.equal(r.updated.days, 3);
  const flags = r.flags.join('\n');
  assert.match(flags, /Open 90\+ days: posted 200 days ago \(first_published\)/);
  assert.match(flags, /Updated recently but posted long ago: updated_at is 3 days ago, first_published is 200 days ago/);
  assert.match(flags, /No pay in the API's pay field/);
  assert.doesNotMatch(flags, /illegal|violat|must comply|\blaws?\b|US states/i);
});

test('Greenhouse: a fresh posting edited a day later is not flagged; an old unedited one is only "open 90+ days"', async () => {
  const pay = [{min_cents: 16500000, max_cents: 21000000, currency_type: 'USD', title: 'Base Salary Range', blurb: ''}];
  const r = await checkPosting('https://boards.greenhouse.io/acme/jobs/1', fake({jobs: [gh(1, 'A', iso(10), iso(1), {pay_input_ranges: pay}), gh(2, 'B', iso(100), iso(100), {pay_input_ranges: pay})]}), NOW);
  assert.deepEqual(r.flags, []);
  const old = await checkPosting('https://boards.greenhouse.io/acme/jobs/2', fake({jobs: [gh(1, 'A', iso(10), iso(1)), gh(2, 'B', iso(100), iso(100), {pay_input_ranges: pay})]}), NOW);
  assert.equal(old.flags.length, 1);
  assert.match(old.flags[0], /^Open 90\+ days/);
  assert.equal(old.listing.salaryMin, 165000);
});

test('Ashby: publishedAt only; no date at all gives a "cannot check age" flag, never an invented date', async () => {
  const r = await checkPosting(`https://jobs.ashbyhq.com/acme/${UUID1}`, fake({jobs: [ab(UUID1, 'Engineer', iso(95)), ab(UUID2, 'Engineer', iso(2))]}), NOW);
  assert.equal(r.posted.field, 'publishedAt');
  assert.equal(r.updated, null);
  assert.equal(r.sameTitle, 1);
  const none = await checkPosting(`https://jobs.ashbyhq.com/acme/${UUID1}`, fake({jobs: [ab(UUID1, 'Engineer', undefined)]}), NOW);
  assert.equal(none.posted, null);
  assert.match(none.flags[0], /No posting date/);
  assert.match(checkLines(none).join('\n'), /Posted: not given by this board's API/);
});

test('not found, unlisted and board errors are reported plainly', async () => {
  const r = await checkPosting('https://jobs.lever.co/acme/gone-1', fake([lever('abc-1', 'X', day(1))]), NOW);
  assert.equal(r.live, false);
  assert.match(checkLines(r).join('\n'), /Not found: lever:acme:gone-1[\s\S]*1 open postings/);
  const unlisted = await checkPosting(`https://jobs.ashbyhq.com/acme/${UUID1}`, fake({jobs: [ab(UUID1, 'E', iso(1), {isListed: false})]}), NOW);
  assert.equal(unlisted.live, false);
  await assert.rejects(() => checkPosting('https://jobs.lever.co/nope/abc', async () => ({ok: false, status: 404}), NOW), /^Error: Couldn't read nope's Lever board \(HTTP 404\)$/);
});

test('hide postings older than N days: off by default, applies to known dates only, validated', async () => {
  const [old, fresh, unknown] = [lever('a', 'Engineer', day(100)), lever('b', 'Engineer', day(10)), lever('c', 'Engineer', undefined)];
  const jobs = await discover('lever:acme', fake([old, fresh, unknown]), undefined, NOW);
  const base = {minAnnual: 1, currency: 'USD', titleTerms: ['engineer'], requiredTerms: ['x'], excludedTerms: [], locations: [], remoteOnly: true};
  const reasonsOf = (j, p) => assess({...j, salaryMin: 100000, currency: 'USD', fetchedAt: NOW}, p, NOW).reasons;
  for (const j of jobs) assert.deepEqual(reasonsOf(j, base), [], 'off by default');
  const rule = {...base, maxAgeDays: 90};
  assert.deepEqual(reasonsOf(jobs[0], rule), ['Posted over 90 days ago']);
  assert.deepEqual(reasonsOf(jobs[1], rule), []);
  assert.deepEqual(reasonsOf(jobs[2], rule), [], 'no date from the API: never hidden on a guess');
  for (const bad of [0, -1, 1.5, '90', NaN, 99999]) assert.throws(() => validatePolicy({...base, maxAgeDays: bad}), /Maximum posting age/);
});

test('pay messages: pay posted but not plain base, empty pay field, and no law sentence', async () => {
  // Anthropic-shaped: a range exists but its title says it is not plain base. Discord-shaped: on-target earnings.
  const anth = gh(1, 'Engineer', iso(10), iso(10), {pay_input_ranges: [{min_cents: 19000000, max_cents: 23000000, currency_type: 'USD', title: 'Annual Salary', blurb: 'The range may also include on-target earnings or commission.'}]});
  const disc = gh(2, 'Account Executive', iso(10), iso(10), {pay_input_ranges: [{min_cents: 27200000, max_cents: 30600000, currency_type: 'USD', title: 'OTE Range', blurb: ''}]});
  const none = gh(3, 'Designer', iso(10), iso(10), {content: 'We pay up to $135,000 per year.'});
  const noneNoAmount = gh(4, 'Writer', iso(10), iso(10));
  const board = fake({jobs: [anth, disc, none, noneNoAmount]});
  const flags = async id => (await checkPosting(`https://boards.greenhouse.io/acme/jobs/${id}`, board, NOW)).flags.join('\n');
  for (const id of [1, 2]) { const f = await flags(id); assert.match(f, /^Pay is posted but not as a plain annual base range/m); assert.doesNotMatch(f, /No posted pay|No pay in/); }
  assert.match(await flags(3), /No pay in the API's pay field, but the description appears to state an amount/);
  assert.match(await flags(4), /No pay in the API's pay field\. The description may still state it/);
  for (const id of [1, 2, 3, 4]) assert.doesNotMatch(await flags(id), /states and cities|require pay ranges|law/i);
});

test('a board-wide updated_at does not trigger the "updated recently" flag and says why', async () => {
  const jobs = Array.from({length: 10}, (_, i) => gh(100 + i, `Role ${i}`, iso(200), iso(2)));
  const r = await checkPosting('https://boards.greenhouse.io/acme/jobs/100', fake({jobs}), NOW);
  assert.ok(!r.flags.some(f => /Updated recently/.test(f)));
  assert.match(checkLines(r).join('\n'), /Updated: .*10 of 10 postings on this board share this update date \(a board-wide change\)/);
  const mixed = jobs.map((j, i) => i ? {...j, updated_at: iso(60 + i * 3)} : j);
  assert.match((await checkPosting('https://boards.greenhouse.io/acme/jobs/100', fake({jobs: mixed}), NOW)).flags.join('\n'), /Updated recently but posted long ago/);
});

test('same title counts the same location and other locations separately', async () => {
  const j = [gh(1, 'Engineer', iso(1), iso(1)), gh(2, 'Engineer', iso(1), iso(1), {location: {name: 'London'}}), gh(3, 'Engineer', iso(1), iso(1), {location: {name: 'Paris'}})];
  const r = await checkPosting('https://boards.greenhouse.io/acme/jobs/1', fake({jobs: j}), NOW);
  assert.equal(r.sameTitle, 0);
  assert.equal(r.sameTitleElsewhere, 2);
  assert.ok(!r.flags.some(f => /same title/.test(f)));
  assert.match(checkLines(r).join('\n'), /0 at the same location, 2 at other locations/);
});

test('employer text is cleaned of terminal escapes, control and bidi characters; Lever currency is validated', async () => {
  const evil = 'Eng\u001b]52;c;QUJD\u0007 \u001b[2J \u001b]8;;https://evil.test\u0007link\u202e \u200b\u0085\u0000x';
  const board = [lever('abc-1', evil, day(3), {categories: {location: 'NY\u001b[31m'}, salaryRange: {min: 150000, max: 180000, currency: 'USD\u001b]0;pwned\u0007', interval: 'per-year-salary'}})];
  const r = await checkPosting('https://jobs.lever.co/acme/abc-1', fake(board), NOW);
  assert.equal(r.listing.salaryMin, null);
  assert.equal(r.listing.currency, null);
  const text = checkLines(r).join('\n');
  assert.doesNotMatch(text, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e]/);
  assert.doesNotMatch(text, /QUJD|pwned|\[2J|\[31m/);
  assert.match(text, /Live: Eng\?/);
});

test('one date format (UTC) for the check and the card; implausible epochs are unknown', () => {
  assert.equal(formatDate(Date.parse('2026-11-20T02:12:00Z')), '2026-11-20 (UTC)');
  assert.equal(apiDate(1.7e9, 'createdAt', NOW), null, 'epoch seconds are not milliseconds');
});
