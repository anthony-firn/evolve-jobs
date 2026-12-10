import {discover, parseBoard} from './core.js';
import {effectivePay} from './pay.js';
// "Is this posting still real?": read one posting from its employer's public job-board API and report facts only.
// Nothing is guessed: a date is shown only when the API supplied it, with the name of the field it came from.
export const OLD_DAYS = 90;
export const RECENT_UPDATE_DAYS = 14;
const DAY = 86400000;
const SUPPORTED = 'Paste a job link from jobs.lever.co/<company>/<id>, boards.greenhouse.io/<company>/jobs/<id>, job-boards.greenhouse.io/<company>/jobs/<id> or jobs.ashbyhq.com/<company>/<id>.';
// Meaning of each date field, as the public APIs document and return them (shown on hover and in the CLI).
export const FIELD_HELP = {
  createdAt: 'Lever createdAt: when the posting was created in Lever. A reposted job gets a new posting and a new date.',
  first_published: 'Greenhouse first_published: when the job was first published on the board.',
  updated_at: 'Greenhouse updated_at: the last time the job was changed in Greenhouse. Any edit counts, and a change can touch many postings on a board at once, so it is not proof of a fresh opening.',
  publishedAt: 'Ashby publishedAt: when the posting was published on the Ashby job board. Ashby\'s public API gives no last-updated date.',
};
export function parsePostingURL(input) {
  let u;
  try {u = new URL(String(input).trim());} catch {throw new Error(`That is not a link. ${SUPPORTED}`);}
  if (u.protocol !== 'https:' || u.username || u.password || u.port) throw new Error(`Use the https link of the posting. ${SUPPORTED}`);
  const parts = u.pathname.split('/').filter(Boolean);
  const host = u.hostname.toLowerCase();
  let provider, board, id;
  if (host === 'jobs.lever.co' && (parts.length === 2 || (parts.length === 3 && parts[2] === 'apply'))) [provider, board, id] = ['lever', parts[0], parts[1]];
  else if ((host === 'boards.greenhouse.io' || host === 'job-boards.greenhouse.io') && parts.length === 3 && parts[1] === 'jobs') [provider, board, id] = ['greenhouse', parts[0], parts[2]];
  else if (host === 'jobs.ashbyhq.com' && (parts.length === 2 || (parts.length === 3 && parts[2] === 'application'))) [provider, board, id] = ['ashby', parts[0], parts[1]];
  else throw new Error(`Not a supported posting link (company-hosted career pages, other regions and links without a posting ID are not supported). ${SUPPORTED}`);
  if (provider === 'greenhouse' && !/^\d{1,20}$/.test(id)) throw new Error(`The Greenhouse link needs a numeric job ID. ${SUPPORTED}`);
  if (provider === 'ashby' && !/^[0-9a-fA-F-]{36}$/.test(id)) throw new Error(`The Ashby link needs the posting ID (a 36-character code). ${SUPPORTED}`);
  if (provider === 'lever' && !/^[a-zA-Z0-9-]{1,100}$/.test(id)) throw new Error(`The Lever link has an invalid posting ID. ${SUPPORTED}`);
  try {parseBoard(`${provider}:${board}`);} catch {throw new Error(`The company name in the link is not valid. ${SUPPORTED}`);}
  return {provider, board, id};
}
const norm = t => String(t || '').trim().replace(/\s+/g, ' ').toLowerCase();
const days = (from, now) => Math.max(0, Math.floor((now - from) / DAY));
// One date format for the check and the listing cards. UTC, so the same posting shows the same day everywhere
// (the same day Lever and Ashby print in their own page data).
export const formatDate = ms => `${new Date(ms).toISOString().slice(0, 10)} (UTC)`;
const BOARD_WIDE = 0.25;
const AMOUNT = /[$€£]\s?\d{2,3}(,\d{3}|\s?k)\b/i;
export async function checkPosting(url, request = fetch, now = Date.now()) {
  const {provider, board, id} = parsePostingURL(url);
  let all;
  try {all = await discover(`${provider}:${board}`, request, now);} catch (error) { // the board could not be read: never report "not found"
    const why = String(error.message).match(/HTTP \d+/)?.[0] || String(error.message).replace(/^[^:]*: /, '');
    throw new Error(`Couldn't read ${board}'s ${provider[0].toUpperCase() + provider.slice(1)} board (${why})`);
  }
  const found = all.find(j => j.postingId.toLowerCase() === id.toLowerCase());
  if (!found) return {live: false, provider, board, id, boardSize: all.length, flags: ['Not in this company\'s current public listings: the posting was closed, filled, unlisted or the link is wrong.']};
  const twins = all.filter(j => j !== found && j.title && norm(j.title) === norm(found.title));
  const sameTitle = twins.filter(j => norm(j.location) === norm(found.location)).length, elsewhere = twins.length - sameTitle;
  const posted = found.listedAt == null ? null : {at: found.listedAt, field: found.listedField, days: days(found.listedAt, now)};
  const updated = found.updatedAt == null ? null : {at: found.updatedAt, field: found.updatedField, days: days(found.updatedAt, now)};
  // A bulk change touches many postings at once; then the date says nothing about this posting.
  if (updated) {
    const sameDay = all.filter(j => j.updatedAt != null && formatDate(j.updatedAt) === formatDate(updated.at)).length;
    if (sameDay >= 3 && sameDay / all.length >= BOARD_WIDE) updated.boardWide = {same: sameDay, total: all.length};
  }
  const flags = [];
  if (!posted) flags.push('No posting date: this board\'s API did not give one, so age cannot be checked.');
  else if (posted.days >= OLD_DAYS) flags.push(`Open ${OLD_DAYS}+ days: posted ${posted.days} days ago (${posted.field}).`);
  if (posted && updated && !updated.boardWide && posted.days >= OLD_DAYS && updated.days <= RECENT_UPDATE_DAYS && updated.at - posted.at > 30 * DAY) flags.push(`Updated recently but posted long ago: ${updated.field} is ${updated.days} days ago, ${posted.field} is ${posted.days} days ago. An update can be a routine edit or a refresh of an old opening; the API does not say which.`);
  if (sameTitle > 0) flags.push(`${sameTitle} other open ${sameTitle === 1 ? 'posting has' : 'postings have'} the same title and location at this company. That can mean several hires, or an evergreen or repeated opening; the listing does not say.`);
  if (found.salaryMin == null) flags.push(found.payField ? 'Pay is posted but not as a plain annual base range (for example on-target earnings, commission or hourly). Read it on the employer page.'
    : AMOUNT.test(found.description) ? 'No pay in the API\'s pay field, but the description appears to state an amount. Read it on the employer page.' : 'No pay in the API\'s pay field. The description may still state it.');
  return {live: true, provider, board, id, boardSize: all.length, listing: found, posted, updated, sameTitle, sameTitleElsewhere: elsewhere, flags};
}
// Employer text is untrusted: remove terminal escape sequences, control characters and bidi/zero-width characters
// before it reaches a terminal or the page.
export const clean = text => String(text)
  .replace(/\u001b\][^\u0007\u001b]*(\u0007|\u001b\\)?/g, '?').replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '?')
  .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g, '?');
// Plain-text lines for the CLI and the browser. Every date line names its API field.
export function checkLines(r) {
  return rawLines(r).map(clean);
}
function rawLines(r) {
  if (!r.live) return [`Not found: ${r.provider}:${r.board}:${r.id}`, `The board lists ${r.boardSize} open postings now and this is not one of them.`, ...r.flags];
  const j = r.listing, pay = j.salaryMin ? effectivePay(j, {currency: j.currency}) : null, line = (d, label) => d ? `${label}: ${formatDate(d.at)}, ${d.days} days ago [${d.field}] ${FIELD_HELP[d.field] || ''}${d.boardWide ? ` ${d.boardWide.same} of ${d.boardWide.total} postings on this board share this update date (a board-wide change), so it says nothing about this posting.` : ''}`.trim() : `${label}: not given by this board's API`;
  return [
    `Live: ${j.title} at ${j.company} (${j.provider})`, line(r.posted, 'Posted'), line(r.updated, 'Updated'),
    j.salaryMin ? `Posted pay: ${j.currency} ${pay.min.toLocaleString()} - ${pay.max ? pay.max.toLocaleString() : 'undisclosed'} / year${j.payTiers?.length > 1 ? ` (lowest of ${j.payTiers.length} tiers)` : ''}${j.payTiers?.some(t => t.kind === 'base' && t.source === 'description') ? ' [read from the description text]' : ''}` : j.payField ? 'Posted pay: not read as a plain annual base range' : 'Posted pay: none given',
    `Location: ${j.location || 'not stated'}${j.remote ? ' (remote)' : ''}`,
    `Other open postings with the same title at this company: ${r.sameTitle} at the same location, ${r.sameTitleElsewhere} at other locations`,
    ...(r.flags.length ? ['Flags:', ...r.flags.map(f => `- ${f}`)] : ['Flags: none']),
    `Employer page: ${j.url}`,
  ];
}
