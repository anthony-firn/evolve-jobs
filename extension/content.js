// Runs in Chrome's isolated content-script world. No page message bridge or external messaging.
import {visibleToUser} from '../src/visible.js';
const CONFIRMED=/application (has been )?(successfully )?(submitted|received)|thank you for applying/i;
(async()=>{
  if (!location.pathname.endsWith('/apply')) {
    if (location.pathname.endsWith('/thanks') && CONFIRMED.test(document.body.innerText)) {
      await chrome.runtime.sendMessage({type:'result',success:true,note:'Employer displayed submission confirmation'});
    }
    return;
  }
  let started=false;
  const send=async message=>{const result=await chrome.runtime.sendMessage(message);if(result.error)throw new Error(result.error);return result;};
  // After a submit, wait for the employer's confirmation text. A person may still be answering a check, so review mode waits longer.
  const watch=seconds=>{let remaining=seconds*2;const timer=setInterval(async()=>{
    const confirmed=CONFIRMED.test(document.body.innerText);
    if(confirmed||--remaining<=0){clearInterval(timer);try{await send({type:'result',success:confirmed,note:confirmed?'Employer displayed submission confirmation':'No confirmation; check employer before retrying'});}catch{/* navigation may have interrupted the page */}}
  },500);};
  try{
    const {profile,autoSubmit}=await send({type:'ready'});started=true;
    if(document.querySelector('iframe[src*="captcha"], [class*="captcha"], [data-sitekey]'))throw new Error('CAPTCHA requires manual application');
    // First decide every value without touching the page: a field's content is readable by the employer's scripts as
    // soon as it is filled, so in review mode nothing is filled until the person has seen the answers and agreed.
    const items=[];
    for(const el of document.querySelectorAll('input,textarea,select')){
      if(['hidden','submit','button'].includes(el.type))continue;
      // Choice controls stop the attempt even when the input itself is invisible (a styled widget): nothing is filled into them.
      if(['checkbox','radio'].includes(el.type)||el.tagName==='SELECT'&&!visibleToUser(el))throw new Error('Consent or choice question needs manual review');
      if(!visibleToUser(el)&&el.type!=='file')continue;
      if(el.type==='file'){
        if(el.name!=='resume')throw new Error('Additional document requested');
        items.push({el,file:true,planned:`${profile.resume.name} (will be attached)`});continue;
      }
      const label=(el.labels?.[0]?.textContent||el.closest('.application-question')?.querySelector('.application-label')?.textContent||el.getAttribute('aria-label')||'').trim();
      const base={name:profile.name,email:profile.email,phone:profile.phone,org:profile.currentCompany};
      // Own properties only: a field labelled "constructor" or "__proto__" must not get an inherited value.
      const answers=profile.answers||{},answer=Object.hasOwn(base,el.name)?base[el.name]:Object.hasOwn(answers,label)?answers[label]:undefined;
      if(answer===undefined||answer==='')throw new Error(`Unanswered field: ${label||el.name||'unknown'}`);
      let option;
      if(el.tagName==='SELECT'){option=[...el.options].find(x=>x.textContent===answer);if(!option)throw new Error(`Answer unavailable: ${label}`);}
      items.push({el,option,answer:String(answer),planned:option?option.textContent:String(answer)});
    }
    if(!items.some(x=>x.file))throw new Error('Required fields or resume incomplete');
    const buttons=[...document.querySelectorAll('button,input[type=submit]')].filter(x=>/^submit application$/i.test((x.textContent||x.value).trim()));
    if(buttons.length!==1)throw new Error('Standard submit control not found');
    const fill=()=>{
      for(const {el,file,option,answer} of items){
        if(file){
          const bytes=Uint8Array.from(atob(profile.resume.data),c=>c.charCodeAt(0));
          const transfer=new DataTransfer();transfer.items.add(new File([bytes],profile.resume.name,{type:profile.resume.type}));el.files=transfer.files;el.dispatchEvent(new Event('change',{bubbles:true}));continue;
        }
        if(option)el.value=option.value;
        else {const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(el,answer);}
        el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));
      }
      return !document.querySelector('input:invalid,textarea:invalid,select:invalid');
    };
    if(autoSubmit){if(!fill())throw new Error('Required fields or resume incomplete');await send({type:'submitting'});buttons[0].click();watch(20);return;}
    // Review mode: the extension never clicks Submit. It shows what it would fill, fills only on the person's click, then waits.
    await send({type:'review'});
    const panel=reviewPanel(buttons[0],items,fill,async()=>{await send({type:'skip'});});
    let sent=false;
    const submitted=async event=>{if(!event.isTrusted||sent)return;sent=true;panel.submitted();try{await send({type:'submitting'});watch(300);}catch{/* the queue may have ended this application */}};
    // A form's submit event fires only after the browser's own validation passes; a button outside a form reports its click.
    // A page script can dispatch either event itself, so only events the browser made count.
    if(buttons[0].form)buttons[0].form.addEventListener('submit',submitted,{capture:true});
    else buttons[0].addEventListener('click',submitted,{capture:true});
  }catch(error){if(started)try{await chrome.runtime.sendMessage({type:'result',success:false,note:error.message});}catch{/* Keep durable reservation on interruption. */}}
})();

// First the answers Evolve Jobs would fill, then (after the person agrees) what the form will send, labelled the way the
// employer labels it and refreshed when the person edits a field. A closed shadow root keeps page scripts and styles out.
// Its buttons ignore clicks not made by a person.
function reviewPanel(submit,items,fill,skip){
  const host=document.createElement('evolve-jobs-review');
  host.style.cssText='all:initial;position:fixed;top:16px;right:16px;z-index:2147483647';
  const root=host.attachShadow({mode:'closed'});
  root.innerHTML=`<style>
    .box{box-sizing:border-box;width:min(380px,calc(100vw - 32px));max-height:calc(100vh - 32px);overflow:auto;background:#0c1117;color:#edf2ef;border:1px solid #b9ed95;border-radius:12px;padding:18px;font:14px/1.5 system-ui,sans-serif;box-shadow:0 10px 40px #0008}
    h2{font-size:16px;margin:0 0 6px}p{margin:0 0 10px;color:#c6d3d6}dl{margin:0 0 12px}dt{font-size:12px;color:#a6b6ba;margin-top:8px}dd{margin:0;overflow-wrap:anywhere;white-space:pre-wrap}
    button{font:inherit;font-weight:650;border-radius:7px;padding:9px 12px;cursor:pointer;margin:4px 6px 0 0}.go{background:#b9ed95;color:#142115;border:0}.skip{background:transparent;color:#edf2ef;border:1px solid #40545e}
    .small{font-size:12px;color:#a6b6ba}.min .body{display:none}[hidden]{display:none}</style>
    <section class="box" role="dialog" aria-labelledby="t"><h2 id="t">Review before anything is filled</h2><div class="body">
    <p id="lead">Nothing is filled in yet, so the page has none of your answers. These are the answers Evolve Jobs would put in this form. Once you click Fill, the employer's page holds them and its scripts can read or send them without your click.</p>
    <dl id="list"></dl>
    <button class="go" id="fill" type="button">Fill the form</button><button class="go" id="goto" type="button" hidden>Go to the Submit button</button><button class="skip" id="skip" type="button">Skip this job</button>
    <p class="small" id="note">Skipping closes this tab and sends nothing. You can still change any answer on the form after it is filled.</p></div>
    <button class="skip" id="hide" type="button">Hide</button></section>`;
  const $=id=>root.getElementById(id);
  const list=$('list');
  let filled=false;
  const labelOf=el=>(el.labels?.[0]?.textContent||el.closest('.application-question')?.querySelector('.application-label')?.textContent||el.getAttribute('aria-label')||el.name||'Field').trim();
  const valueOf=el=>el.type==='file'?[...el.files].map(f=>`${f.name} (attached)`).join(', ')||'No file':el.tagName==='SELECT'?el.selectedOptions[0]?.textContent||'':el.value;
  const render=()=>{list.replaceChildren(...items.flatMap(({el,planned})=>{const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=labelOf(el).replace(/\s*\*$/,'');dd.textContent=(filled?valueOf(el):planned)||'(blank)';return [dt,dd];}));};
  render();
  for(const {el} of items){el.addEventListener('input',render);el.addEventListener('change',render);}
  $('fill').addEventListener('click',event=>{
    if(!event.isTrusted||filled)return;
    filled=true;const complete=fill();render();
    $('t').textContent='Review before you send';$('fill').hidden=true;$('goto').hidden=false;
    $('lead').textContent=`Evolve Jobs filled this form and has not clicked Submit. The employer's page now holds these answers, and its scripts can read or send them without your click. Check every answer, then click Submit application on the form yourself.${complete?'':' Some required fields are still empty: fill them in yourself.'}`;
  });
  $('goto').addEventListener('click',event=>{if(!event.isTrusted)return;submit.scrollIntoView({block:'center'});submit.focus();});
  $('skip').addEventListener('click',async event=>{if(!event.isTrusted)return;event.target.disabled=true;try{await skip();}catch(error){event.target.disabled=false;$('lead').textContent=error.message;}});
  $('hide').addEventListener('click',()=>{const box=root.querySelector('.box');box.classList.toggle('min');$('hide').textContent=box.classList.contains('min')?'Show':'Hide';});
  document.documentElement.append(host);
  return {submitted(){$('t').textContent='This form was submitted';$('lead').textContent='These are the answers the form held when it was submitted. Evolve Jobs recorded it and will not send this application again.';for(const id of ['fill','goto','skip','note'])$(id).remove();}};
}
