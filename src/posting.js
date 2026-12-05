import {discover, parseBoard} from './core.js';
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
  updated_at: 'Greenhouse updated_at: the last time the job was changed in Greenhouse. Any edit counts, so it is not proof of a fresh opening.',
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
const sameTitle = (a, b) => a.trim().replace(/\s+/g, ' ').toLowerCase() === b.trim().replace(/\s+/g, ' ').toLowerCase();
const days = (from, now) => Math.max(0, Math.floor((now - from) / DAY));
export async function checkPosting(url, request = fetch, now = Date.now()) {
  const {provider, board, id} = parsePostingURL(url);
  const all = await discover(`${provider}:${board}`, request); // throws "HTTP 404" etc. when the board itself cannot be read
  const found = all.find(j => j.postingId.toLowerCase() === id.toLowerCase());
  if (!found) return {live: false, provider, board, id, boardSize: all.length, flags: ['Not in this company\'s current public listings: the posting was closed, filled, unlisted or the link is wrong.']};
  const others = all.filter(j => j !== found && j.title && sameTitle(j.title, found.title)).length;
  const posted = found.listedAt == null ? null : {at: found.listedAt, field: found.listedField, days: days(found.listedAt, now)};
  const updated = found.updatedAt == null ? null : {at: found.updatedAt, field: found.updatedField, days: days(found.updatedAt, now)};
  const flags = [];
  if (!posted) flags.push('No posting date: this board\'s API did not give one, so age cannot be checked.');
  else if (posted.days >= OLD_DAYS) flags.push(`Open ${OLD_DAYS}+ days: posted ${posted.days} days ago (${posted.field}).`);
  if (posted && updated && posted.days >= OLD_DAYS && updated.days <= RECENT_UPDATE_DAYS && updated.at - posted.at > 30 * DAY) flags.push(`Updated recently but posted long ago: ${updated.field} is ${updated.days} days ago, ${posted.field} is ${posted.days} days ago. An update can be a routine edit or a refresh of an old opening; the API does not say which.`);
  if (others > 0) flags.push(`${others} other open ${others === 1 ? 'posting has' : 'postings have'} the same title at this company. That can mean several hires, or an evergreen or repeated opening; the listing does not say.`);
  if (found.salaryMin == null) flags.push('No posted pay read: this tool found no annual base pay range in the posting. Some US states and cities require pay ranges in postings; this tool does not check whether a rule applies.');
  return {live: true, provider, board, id, boardSize: all.length, listing: found, posted, updated, sameTitle: others, flags};
}
// Plain-text lines for the CLI and the browser. Every date line names its API field.
export function checkLines(r) {
  if (!r.live) return [`Not found: ${r.provider}:${r.board}:${r.id}`, `The board lists ${r.boardSize} open postings now and this is not one of them.`, ...r.flags];
  const j = r.listing, line = (d, label) => d ? `${label}: ${new Date(d.at).toISOString().slice(0, 10)} (${d.days} days ago) [${d.field}] ${FIELD_HELP[d.field] || ''}`.trim() : `${label}: not given by this board's API`;
  return [
    `Live: ${j.title} at ${j.company} (${j.provider})`, line(r.posted, 'Posted'), line(r.updated, 'Updated'),
    j.salaryMin ? `Posted pay: ${j.currency} ${j.salaryMin.toLocaleString()} – ${j.salaryMax ? j.salaryMax.toLocaleString() : 'undisclosed'} / year` : 'Posted pay: none read',
    `Location: ${j.location || 'not stated'}${j.remote ? ' (remote)' : ''}`,
    `Other open postings with the same title at this company: ${r.sameTitle}`,
    ...(r.flags.length ? ['Flags:', ...r.flags.map(f => `- ${f}`)] : ['Flags: none']),
    `Employer page: ${j.url}`,
  ];
}
