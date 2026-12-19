import {SimplePool, finalizeEvent, verifyEvent} from 'nostr-tools';
import {KIND, TOPIC, parsePublicJob, publicJob} from './core.js';
export function relayURLs(urls) {
  if (!Array.isArray(urls) || urls.length < 1 || urls.length > 8 || urls.some(x => {try {return new URL(x).protocol !== 'wss:';} catch {return true;}})) throw new Error('Choose 1 to 8 wss:// relays');
  return urls;
}
export function makeEvent(job, key) {
  const listing = parsePublicJob(publicJob(job));
  if (listing.provider === 'hn') throw new Error('Hacker News posts are never published');
  return finalizeEvent({kind: KIND, created_at: Math.floor(Date.now()/1000), tags: [['d', listing.id], ['t', TOPIC]], content: JSON.stringify(listing)}, key);
}
export function readEvent(raw) {
  // Reconstruct wire fields so an in-memory cached verification flag cannot survive mutation.
  const event = Object.fromEntries(['id','pubkey','created_at','kind','tags','content','sig'].map(k => [k, raw[k]]));
  if (event.kind !== KIND || !verifyEvent(event) || !event.tags.some(x => x[0] === 't' && x[1] === TOPIC) || event.content.length > 75000 || event.created_at > Date.now()/1000 + 300 || event.created_at < Date.now()/1000 - 86400) throw new Error('Invalid or stale event');
  const job = parsePublicJob(JSON.parse(event.content));
  if (job.provider === 'hn') throw new Error('Hacker News posts are not accepted from relays'); // this client never publishes them, so a relay copy is forged
  if (!event.tags.some(x => x[0] === 'd' && x[1] === job.id)) throw new Error('Wrong event identity');
  // A relay peer can write any date, so a relayed copy carries none; the application client refreshes it from the employer.
  // The company name is the publisher's claim. It stays only if it agrees with the board the apply link is built from;
  // otherwise the board name is shown. Either way the copy is marked relayed, so it reads as unverified until refreshed.
  const slug = x => x.toLowerCase().replace(/[^a-z0-9]/g, '');
  const agrees = slug(job.board) && (slug(job.company).includes(slug(job.board)) || slug(job.board).includes(slug(job.company)) && slug(job.company).length >= 3);
  return {...job, company: agrees ? job.company : job.board, relayed: true, listedAt: null, listedField: null, updatedAt: null, updatedField: null};
}
export async function receive(urls) {
  relayURLs(urls);
  const pool = new SimplePool();
  try {
    const events = await pool.querySync(urls, {kinds: [KIND], '#t': [TOPIC], since: Math.floor(Date.now()/1000)-86400, limit: 200}, {maxWait: 10000});
    const jobs = new Map();
    for (const event of events) {try {const j = readEvent(event); if (!jobs.has(j.id) || jobs.get(j.id).fetchedAt < j.fetchedAt) jobs.set(j.id,j);} catch { /* untrusted gossip */ }}
    return [...jobs.values()];
  } finally {pool.close(urls);}
}
export async function publish(urls, jobs, key) {
  relayURLs(urls);
  const pool = new SimplePool();
  try { for (const job of jobs) {
    const results = await Promise.allSettled(pool.publish(urls, makeEvent(job, key), {maxWait: 10000}));
    if (!results.some(x => x.status === 'fulfilled')) throw new Error('No relay accepted the listing');
  }} finally {pool.close(urls);}
}
