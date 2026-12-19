import {assess, discover, parsePublicJob, validatePolicy, setMatcher} from '../src/core.js';
import {loadMatcher} from '../src/wasm.js';
const ready=loadMatcher(chrome.runtime.getURL('matcher.wasm')).then(setMatcher);
let serial=Promise.resolve();
function locked(fn){const next=serial.then(fn);serial=next.catch(()=>{});return next;}
const empty=()=>({running:false,history:[],active:null});
function validate(s){validatePolicy(s.plan.policy);if(!s.truthful||!s.profile.name.trim()||!s.profile.email.includes('@')||!s.profile.resume?.data||!s.employers.length||!Number.isInteger(s.maxPerDay)||s.maxPerDay<1||s.maxPerDay>25)throw new Error('Set a truthful profile, resume, employers and daily attempt limit');if(s.autoSubmit!==undefined&&typeof s.autoSubmit!=='boolean')throw new Error('Invalid submit setting');s.plan.jobs=s.plan.jobs.map(parsePublicJob);}
// Review is the default: the extension fills a form and stops. Only an explicit autoSubmit:true lets it click Submit.
const autoSubmit=s=>s?.autoSubmit===true;
const mark=(entry,status,note)=>{entry.status=status;entry.updated=Date.now();if(note!==undefined)entry.note=note;};
// A review can take as long as the person needs, but only while its tab is still showing that form.
async function reviewTabOpen(entry){try{const tab=await chrome.tabs.get(entry.tab),url=new URL(tab.url||tab.pendingUrl||''),expected=new URL(entry.url);return url.origin===expected.origin&&url.pathname===expected.pathname;}catch{return false;}}
async function advance(){
  await ready;
  const data=await chrome.storage.local.get(['state','settings']), state=data.state||empty(), s=data.settings;
  if(!state.running||!s)return;
  if(state.active){
    const active=state.history.find(x=>x.id===state.active);
    if(active.status==='review'){if(await reviewTabOpen(active))return;mark(active,'needs-review','Review tab closed or left the form before you submitted; Evolve Jobs sent nothing');}
    else{if(Date.now()-(active.updated||active.at)<300000)return;mark(active,'uncertain','Interrupted or timed out; check employer before any retry');}
    state.active=null;await chrome.storage.local.set({state});
  }
  validate(s);
  const day=new Date().toISOString().slice(0,10);
  if(state.history.filter(x=>new Date(x.at).toISOString().slice(0,10)===day).length>=s.maxPerDay){state.running=false;await chrome.storage.local.set({state});return;}
  for(const candidate of s.plan.jobs){
    // Only Lever forms have a tested adapter; other providers stay manual.
    if(candidate.provider!=='lever'||!s.employers.includes(candidate.board)||state.history.some(x=>x.id===candidate.id))continue;
    let live;
    try{live=(await discover(`lever:${candidate.board}`)).find(x=>x.id===candidate.id);}catch(error){state.note=error.message;await chrome.storage.local.set({state});return;}
    if(!live||!assess(live,s.plan.policy).eligible)continue;
    const entry={id:live.id,url:live.applyUrl,at:Date.now(),updated:Date.now(),status:'reserved'};
    state.history.push(entry);state.active=entry.id;
    await chrome.storage.local.set({state});
    try{const tab=await chrome.tabs.create({url:'about:blank',active:!autoSubmit(s)});entry.tab=tab.id;await chrome.storage.local.set({state});await chrome.tabs.update(tab.id,{url:live.applyUrl});}
    catch(error){mark(entry,'needs-review',error.message);state.active=null;await chrome.storage.local.set({state});}
    return;
  }
  state.running=false;state.note='No unattempted matching roles remain';await chrome.storage.local.set({state});
}
async function handle(message,sender){
  const data=await chrome.storage.local.get(['settings','state']),state=data.state||empty();
  const ownPanel=sender.url===chrome.runtime.getURL('panel.html');
  if(['save','start','stop','clear'].includes(message.type)){
    if(!ownPanel)throw new Error('Open the extension panel');
    if(message.type==='save'){if(state.active)throw new Error('Wait for the current application to finish before editing settings');validate(message.settings);await chrome.storage.local.set({settings:message.settings});return {message:'Saved'};}
    if(message.type==='clear'){if(state.active)throw new Error('Close the active employer tab before deleting the profile');state.running=false;await chrome.storage.local.set({state});await chrome.storage.local.remove('settings');return {message:'Profile and resume deleted; application history kept for duplicate protection'};}
    if(message.type==='start'){if(!data.settings)throw new Error('Save your configuration first');validate(data.settings);state.running=true;await chrome.alarms.create('advance',{periodInMinutes:1});}
    if(message.type==='stop')state.running=false;
    await chrome.storage.local.set({state});
    if(message.type==='start')queueMicrotask(()=>locked(advance));
    return {message:message.type==='stop'?'Queue stopped. An application already open stays open; close its employer tab to end it.':autoSubmit(data.settings)?'Queue started. Automatic submit is on: matching applications are sent without your review.':'Queue started. Each application opens in a tab, shows the answers it would fill, and waits for you to click Fill the form, review it and click Submit.'};
  }
  const entry=state.history.find(x=>x.id===state.active);
  const senderURL=sender.url?new URL(sender.url):null;
  const expected=entry?new URL(entry.url):null;
  const applicationPage=expected&&senderURL?.origin===expected.origin&&senderURL.pathname===expected.pathname;
  const thanksPage=expected&&senderURL?.origin===expected.origin&&senderURL.pathname===expected.pathname.replace(/\/apply$/, '/thanks');
  if(!entry||entry.tab!==sender.tab?.id||!(applicationPage||message.type==='result'&&thanksPage&&entry.status==='submitting'))throw new Error('No authorized application for this tab');
  if(message.type==='ready'){
    if(entry.status!=='reserved')throw new Error('This application was already started; inspect history');
    if(!state.running)throw new Error('Queue stopped');
    mark(entry,'filling');await chrome.storage.local.set({state});return {profile:data.settings.profile,autoSubmit:autoSubmit(data.settings)};
  }
  if(message.type==='review'){if(entry.status!=='filling'||autoSubmit(data.settings))throw new Error('Unexpected application state');mark(entry,'review','Waiting for you: review the answers, fill the form, then click Submit');await chrome.storage.local.set({state});return {ok:true};}
  if(message.type==='skip'){
    if(entry.status!=='review')throw new Error('Only an application waiting for review can be skipped');
    mark(entry,'skipped','You skipped it; nothing was sent');state.active=null;await chrome.storage.local.set({state});
    chrome.tabs.remove(entry.tab).catch(()=>{});queueMicrotask(()=>locked(advance));return {ok:true};
  }
  if(message.type==='submitting'){
    // Automatic mode: only while the queue runs. Review mode: the person clicked the form's own Submit button.
    if(!(entry.status==='filling'&&state.running&&autoSubmit(data.settings)||entry.status==='review'))throw new Error('Submission is not authorized');
    mark(entry,'submitting','May have been sent; do not retry automatically');await chrome.storage.local.set({state});return {ok:true};
  }
  if(message.type==='result'){
    if(!['filling','submitting'].includes(entry.status))throw new Error('Unexpected application state');
    mark(entry,message.success&&entry.status==='submitting'?'submitted':entry.status==='submitting'?'uncertain':'needs-review',String(message.note||'').slice(0,500));state.active=null;await chrome.storage.local.set({state});queueMicrotask(()=>locked(advance));return {ok:true};
  }
  throw new Error('Unknown message');
}
chrome.runtime.onMessage.addListener((msg,sender,reply)=>{locked(()=>handle(msg,sender)).then(reply,e=>reply({error:e.message}));return true;});
chrome.alarms.onAlarm.addListener(()=>locked(advance).catch(console.error));
chrome.action.onClicked.addListener(()=>chrome.tabs.create({url:chrome.runtime.getURL('panel.html')}));
chrome.tabs.onRemoved.addListener(tabId=>locked(async()=>{const{state}=await chrome.storage.local.get('state');const entry=state?.history.find(x=>x.id===state.active&&x.tab===tabId);if(entry){if(entry.status==='review')mark(entry,'needs-review','Review tab closed before you submitted; Evolve Jobs sent nothing');else mark(entry,['submitting','filling'].includes(entry.status)?'uncertain':'needs-review','Employer tab closed; check for submission');state.active=null;await chrome.storage.local.set({state});await advance();}}));
