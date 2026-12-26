import {loadMatcher} from '../src/wasm.js';
import {assess, parsePublicJob, discover, setMatcher, validatePolicy, REVIEW_GROUP} from '../src/core.js';
import {checkPosting, checkLines, formatDate, FIELD_HELP} from '../src/posting.js';
import {discoverHN} from '../src/hn.js';
import {generateSecretKey} from 'nostr-tools';
import {publish, receive} from '../src/network.js';
const $ = s => document.querySelector(s);
const form = $('#rules');
let jobs = [], policy, ready = false; // ready: the matcher has loaded and the list can be drawn
// Restore the saved rules and start saving edits before the matcher download (an await) finishes; otherwise a slow
// download leaves the defaults showing, and a quick edit or reload loses what the person typed.
try {
  const saved = JSON.parse(localStorage.getItem('evolve-jobs-rules'));
  if (saved) for (const [key,value] of Object.entries(saved)) {
    const field = form.elements.namedItem(key);
    if (field) {if (field.type === 'checkbox') field.checked = value === true; else field.value = Array.isArray(value) ? value.join(', ') : value;}
  }
} catch {message('Saved rules unavailable; using the defaults.');}
// Rule edits are saved as they are made: a second after typing stops, at once when a field is left or Save is pressed,
// and when the page is hidden or left. A value typed so far is saved after that pause too (the next key replaces it), so
// an edit survives a closed tab; the unchanged-rules check keeps further pauses from redrawing the list. Rules that would
// not work are not saved; the line under Save says what to check.
// applied: the rules the list is drawn with, as JSON (from when the matcher has loaded); kept: the rules in storage.
// Unchanged rules are not applied or stored again: redrawing the list when a field loses focus would swallow the click
// (on a listing link, say) that took the focus away. Save always stores, as another tab may have stored other rules.
// stored: whether the last attempt to store worked.
let saveTimer = 0, stored = true, applied = null, kept = (()=>{try {return localStorage.getItem('evolve-jobs-rules');} catch {return null;}})();
const SAVED = 'Search rules saved in this browser.', SESSION = 'Rules applied for this session; browser storage is unavailable.';
// how: 'typing' (the pause after typing), 'leave' (a field lost focus), 'save' (the button) or 'hide' (the page is left).
function saveRules(how) {
  clearTimeout(saveTimer); saveTimer = 0;
  if (how === 'save') drawPending(); // Save's own click has landed: draw now
  const p = readRules(), status = text => rulesStatus(text, how === 'leave' || how === 'save');
  const bad = [...form.elements].find(el => el.willValidate && !el.checkValidity()) || ['titleTerms','requiredTerms'].map(key => form.elements[key]).find(el => !p[el.name].length);
  if (bad) return status(`Not saved yet. Check ${bad.labels[0].textContent.split(' (')[0].trim()}.`);
  if (!p.remoteOnly && !p.locations.length) return status('Not saved yet. Tick Remote roles only or fill in a location.');
  try {validatePolicy(p);} catch(error) {return status(`Not saved yet. ${error.message}.`);}
  const json = JSON.stringify(p);
  if (ready && json !== applied) {policy = p; applied = json; draw();}
  if (json !== kept || how === 'save') try {localStorage.setItem('evolve-jobs-rules', json); kept = json; stored = true;} catch {stored = false;}
  status(stored ? SAVED : SESSION);
}
// Said next to the control the person used (the page's status line is far from it on a phone). The same words again
// toggle a trailing no-break space, so screen readers announce them while nothing on the page moves: clearing the line
// first let scroll anchoring shift the page under a click in progress, and the click missed.
function say(el, text) {el.textContent = el.textContent === text ? text + '\u00a0' : text;}
// Leaving a field and pressing Save are announced; a save while typing changes the words only when they change, so a
// screen reader is not interrupted at every pause. Save pressed straight after leaving a field (one click) is said once.
let said = {text: null, at: 0};
function rulesStatus(text, announce) {
  const el = $('#rules-status'), now = Date.now();
  if (announce && !(said.text === text && now - said.at < 1000)) {said = {text, at: now}; say(el, text);}
  else if (said.text !== text) {said = {...said, text}; el.textContent = text;}
}
form.addEventListener('input', ()=>{clearTimeout(saveTimer); saveTimer = setTimeout(saveRules, 1000, 'typing');});
form.addEventListener('change', ()=>saveRules('leave'));
form.addEventListener('submit', event=>{event.preventDefault(); saveRules('save');});
// A press that takes the focus out of a field (on a listing link, say) saves the rules on its mousedown. The list is
// redrawn after the press ends, so the click lands on the card that was under the pointer. (The rules panel is also no
// scroll anchor, see style.css: the line under Save growing would otherwise move the page under that press.)
let pressing = false, redraw = false;
function draw() {if (pressing) redraw = true; else render();}
function drawPending() {if (redraw) {redraw = false; render();}}
// Only a primary press clicks. A context menu or a drag swallows the pointerup, so those (and the window losing focus;
// not a capture listener, which would also hear every field's blur) end the press too.
const release = ()=>{pressing = false; setTimeout(drawPending);};
addEventListener('pointerdown', event=>{if (event.isPrimary && event.button === 0) pressing = true;}, true);
for (const type of ['pointerup', 'pointercancel', 'contextmenu', 'dragstart']) addEventListener(type, release, true);
addEventListener('blur', release);
// A phone may close a hidden tab without a pagehide, so a pending edit is saved as soon as the page is hidden too.
const flush = ()=>{if (saveTimer) saveRules('hide');};
addEventListener('pagehide', flush);
document.addEventListener('visibilitychange', ()=>{if (document.visibilityState === 'hidden') flush();});
// Chrome steps a focused number field when the mouse wheel turns over it, so scrolling the page past the pay floor would
// quietly save 129999 for 130000. Leaving the field first (which saves it) lets the wheel scroll the page instead.
for (const el of form.querySelectorAll('input[type=number]')) el.addEventListener('wheel', ()=>{if (document.activeElement === el) el.blur();}, {passive: true});
$('a[download]').addEventListener('click', ()=>say($('#download-status'), "Download started. Look for evolve-jobs-extension.zip in your browser's downloads."));
try {setMatcher(await loadMatcher(new URL('./matcher.wasm', location.href)));}
catch(error) {$('#status').textContent=error.message; throw error;}
const live = new WeakSet(); // HN posts loaded from Hacker News in this session; imported or relayed copies are not trusted for links
function message(text) {$('#status').textContent = text;}
// The example and the file import sit at the top of the page, far above the list: show what they loaded, or why not.
function showResult(loaded) {$('#status').scrollIntoView({block:'start'});if (loaded) $('#listings').focus({preventScroll:true});}
function readRules() {
  const data = new FormData(form);
  const p = {minAnnual:Number(data.get('minAnnual')),currency:data.get('currency').trim(),remoteOnly:data.has('remoteOnly')};
  const age=String(data.get('maxAgeDays')||'').trim();if(age)p.maxAgeDays=Number(age); // blank = off
  for (const key of ['titleTerms','requiredTerms','excludedTerms','locations']) p[key] = data.get(key).split(',').map(x=>x.trim()).filter(Boolean);
  return p;
}
policy = readRules(); applied = JSON.stringify(policy); ready = true; // what the list is first drawn with, even a half-finished edit
function node(tag, text, className) {const el=document.createElement(tag);el.textContent=text;if(className)el.className=className;return el;}
const group=({result})=>result.eligible?0:result.review?1:2;
function render() {
  const root = $('#listings'); root.replaceChildren();
  let rows;
  try {rows=jobs.map(job=>({job,result:assess(job,policy)})).sort((a,b)=>group(a)-group(b));}
  catch(error) {message(error.message);return;}
  $('#count').textContent = `${rows.filter(x=>x.result.eligible).length} rule matches / ${rows.filter(x=>x.result.review).length} needs review / ${jobs.length} listings`;
  if (!jobs.length) {const p=node('p','No listings yet. Start with '),a=node('a','the fictional example or a file of listings');a.href='#start';p.append(a,' at the top of the page, or search employer boards above.');root.append(p);}
  let shown=-1;
  for (const {job,result} of rows) {
    if (group({result})===1&&shown!==1) root.append(node('h3',`${REVIEW_GROUP[0].toUpperCase()+REVIEW_GROUP.slice(1)}: these listings pass your other rules, but no annual pay was posted or it could not be read. Read each post.`,'review'));
    shown=group({result});
    const card=node('article','','job');
    card.append(node('p',`${job.company}${job.relayed?` (board ${job.provider}:${job.board}, unverified, from a relay)`:''} | ${job.location}${job.remote?(job.provider==='hn'?' | Remote (where it is allowed is not read)':' | Remote'):''}`),node('h3',job.title||'Role not stated'));
    const pay=result.pay;card.append(node('p',pay?.min ? `${pay.currency} ${pay.min.toLocaleString()} - ${pay.max?.toLocaleString() || 'undisclosed'} / year${pay.source==='description'?' (read from the description)':''}${pay.tier?` | ${pay.tier}`:''}${pay.note?` | ${pay.note.replace(/no tier names your region; lowest (\w+) tier used/,'lowest $1 tier shown (choosing a region is CLI only for now)')}`:''}` : `Annual pay not confirmed${pay?.note?` | ${pay.note}`:''}`,'pay'));
    card.append(node('p',result.eligible?'Matches your rules. Review the full employer requirements.':result.review?(job.payUnread?'Needs review: this post has pay figures that could not be read. Check them. Everything else matches.':'Needs review: no annual pay posted. Everything else matches.'):result.reasons.join(' | '),result.eligible?'':'reasons'));
    if (job.lowConfidence) card.append(node('p','Unstructured Hacker News post: company, role and place were not read. Read the post.','small'));
    if (job.provider==='hn') {const d=document.createElement('details');d.append(node('summary','Read the post (plain text)'),node('pre',job.description));card.append(d);
      let u=null;if(live.has(job)&&job.contact)try{u=new URL(job.contact);}catch{u=null;}
      if(u&&(u.protocol==='https:'||u.protocol==='http:')){const c=node('a','First link in the post');c.href=u.href;c.target='_blank';c.rel='noopener noreferrer nofollow';card.append(c);}
      else if(job.contact)card.append(node('p',`Contact in post (not a link): ${job.contact}`,'small'));}
    if (job.listedAt) {const p=node('p',`Posted ${formatDate(job.listedAt)} (${Math.max(0,Math.floor((Date.now()-job.listedAt)/86400000))} days ago) | from the employer's ${job.listedField} field${job.updatedAt?` | updated ${formatDate(job.updatedAt)} (${job.updatedField})`:''}`,'small');p.title=[FIELD_HELP[job.listedField],job.updatedAt&&FIELD_HELP[job.updatedField]].filter(Boolean).join(' ');card.append(p);}
    else if (job.provider!=='hn') card.append(node('p','Posting date not available (not given by the employer\'s API, or a relayed copy: refresh it from the employer).','small'));
    card.append(node('p',`${job.provider==='hn'&&job.postedAt?`Posted ${formatDate(job.postedAt)} | `:''}Fetched ${new Date(job.fetchedAt).toLocaleString()} | ${job.provider==='hn'?'Unverified post by an HN user':'Unverified until refreshed from employer'}`,'small'));
    if (!job.board.startsWith('fictional-')) {const a=node('a',job.provider==='hn'?'Open on Hacker News':'Review employer listing');a.href=job.url;a.target='_blank';a.rel='noopener noreferrer';card.append(a);}
    root.append(card);
  }
}
$('#import').addEventListener('change',async event=>{
  try {const file=event.target.files[0];if(!file)return;if(file.size>5_000_000)throw new Error('Choose a JSON file under 5 MB');
    const data=JSON.parse(await file.text());if(!Array.isArray(data)||data.length>5000)throw new Error('Expected an array of up to 5,000 listings');
    jobs=[...new Map(data.map(parsePublicJob).map(j=>[j.id,j])).values()];render();message(`Imported ${jobs.length} listings. Peer data requires employer verification.`);showResult(true);
  } catch(error){message(error.message);showResult(false);}
});
$('#plan').addEventListener('click',()=>{const url=URL.createObjectURL(new Blob([JSON.stringify({version:1,policy,jobs:jobs.filter(j=>j.provider==='lever'&&!j.board.startsWith('fictional-'))},null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='application-plan.json';a.click();const skipped=jobs.filter(j=>j.provider!=='lever'&&!j.board.startsWith('fictional-')).length;message(skipped?`Exported Lever listings only. ${skipped} Hacker News, Greenhouse or Ashby listings link out and are not in the plan.`:'Exported the application plan.');setTimeout(()=>URL.revokeObjectURL(url),1000);});
$('#export').addEventListener('click',()=>{const url=URL.createObjectURL(new Blob([JSON.stringify(jobs,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='jobs.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});
$('#connect').addEventListener('click',async()=>{
  $('#connect').disabled=true;message('Requesting public listings from the selected relays...');
  try{const received=await receive($('#relays').value.split(',').map(x=>x.trim()).filter(Boolean));jobs=[...new Map([...jobs,...received].map(j=>[j.id,j])).values()];render();message(`Received ${received.length} listings. This new network may have no publishers yet.`);}catch(error){message(error.message);}finally{$('#connect').disabled=false;}
});
$('#example').addEventListener('click',()=>{jobs=[{version:1,provider:'lever',board:'fictional-example',postingId:'example',id:'lever:fictional-example:example',title:'Fictional JavaScript engineer (example only)',company:'Fictional company',location:'United States',remote:true,description:'Example JavaScript position. This is not a real vacancy.',salaryMin:120000,salaryMax:155000,currency:'USD',fetchedAt:Date.now()}];render();message('Fictional example loaded. It cannot be submitted to an employer.');showResult(true);});
render();

$('#check').addEventListener('click', async()=>{
  const out=$('#check-result');out.replaceChildren();$('#check').disabled=true;
  try {const r=await checkPosting($('#check-url').value);
    checkLines(r).forEach(t=>out.append(node('p',t,/^- |^Flags: none|^Flags:$/.test(t)?'small':'')));
  }catch(error){out.append(node('p',error.message,'reasons'));}finally{$('#check').disabled=false;}
});
$('#discover-hn').addEventListener('click', async()=>{
  $('#discover-hn').disabled=true;message('Fetching the Hacker News thread...');
  try {const r=await discoverHN($('#hn-month').value.trim(),fetch,(n,total)=>message(`Reading Hacker News comments ${n}/${total}...`));
    r.jobs.forEach(j=>live.add(j));jobs=[...new Map([...jobs,...r.jobs].map(j=>[j.id,j])).values()];render();message(`${r.title}: ${r.jobs.length} posts, ${r.jobs.filter(j=>j.salaryMin).length} with a posted annual pay range.${r.failed?` ${r.failed} comments failed to load.`:''}`);
  }catch(error){message(error.message);}finally{$('#discover-hn').disabled=false;}
});
$('#discover').addEventListener('click', async()=>{
  const boards=[...new Set($('#boards').value.split(',').map(x=>x.trim()).filter(Boolean))];
  if (!boards.length || boards.length>8) {message('Enter 1 to 8 employer board names.');return;}
  $('#discover').disabled=true;message('Fetching current listings directly from employers...');
  const found=[], errors=[];
  try {for(const board of boards){try{found.push(...await discover(board));}catch(error){errors.push(error.message);}}
    jobs=[...new Map([...jobs,...found].map(j=>[j.id,j])).values()];render();message(`Fetched ${found.length} employer listings.${errors.length?' '+errors.join('; '):''}`);
  }finally{$('#discover').disabled=false;}
});

// Trusted Types (see _headers): the page's only script URL is its own service worker, and the one policy allows nothing else.
// A host CSP whose trusted-types list lacks jobs-sw makes createPolicy throw; that only skips offline caching.
const SW = './service-worker.js';
try {
  const swURL = self.trustedTypes ? trustedTypes.createPolicy('jobs-sw', {createScriptURL: url => {if (url !== SW) throw new TypeError('Blocked script URL'); return url;}}).createScriptURL(SW) : SW;
  if ('serviceWorker' in navigator) navigator.serviceWorker.register(swURL).catch(()=>{});
} catch {}

let publicSigningKey;
$('#share').addEventListener('click',async()=>{
  $('#share').disabled=true;
  try {
    if(!$('#share-ack').checked)throw new Error('Tick the box to confirm you understand what a relay can infer from the listings you share.');
    const urls=$('#relays').value.split(',').map(x=>x.trim()).filter(Boolean);
    const selected=jobs.filter(j=>!j.board.startsWith('fictional-')&&j.provider!=='hn'&&assess(j,policy).eligible).slice(0,25);
    if(!selected.length)throw new Error('Find matching employer listings before sharing.');
    message('Refreshing public listings from employers before sharing...');
    const current=[];
    for(const board of new Set(selected.map(j=>`${j.provider}:${j.board}`))){
      const live=await discover(board);
      current.push(...live.filter(j=>selected.some(x=>x.id===j.id)&&assess(j,policy).eligible));
    }
    if(!current.length)throw new Error('No matching listings remain at the employer.');
    publicSigningKey ||= generateSecretKey();
    await publish(urls,current,publicSigningKey);
    message(`Shared ${current.length} public employer listings. Your profile and search rules were not published, but a relay can infer them from which listings matched.`);
  }catch(error){message(error.message);}finally{$('#share').disabled=false;}
});
