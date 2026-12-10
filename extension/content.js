// Runs in Chrome's isolated content-script world. No page message bridge or external messaging.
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
    let attached=false;
    const filled=[];
    for(const el of document.querySelectorAll('input,textarea,select')){
      if(['hidden','submit','button'].includes(el.type)||!el.getClientRects().length&&el.type!=='file')continue;
      if(el.type==='file'){
        if(el.name!=='resume')throw new Error('Additional document requested');
        const bytes=Uint8Array.from(atob(profile.resume.data),c=>c.charCodeAt(0));
        const transfer=new DataTransfer();transfer.items.add(new File([bytes],profile.resume.name,{type:profile.resume.type}));el.files=transfer.files;el.dispatchEvent(new Event('change',{bubbles:true}));attached=true;filled.push(el);continue;
      }
      if(['checkbox','radio'].includes(el.type))throw new Error('Consent or choice question needs manual review');
      const label=(el.labels?.[0]?.textContent||el.closest('.application-question')?.querySelector('.application-label')?.textContent||el.getAttribute('aria-label')||'').trim();
      const base={name:profile.name,email:profile.email,phone:profile.phone,org:profile.currentCompany};
      const answer=Object.hasOwn(base,el.name)?base[el.name]:profile.answers[label];
      if(answer===undefined||answer==='')throw new Error(`Unanswered field: ${label||el.name||'unknown'}`);
      if(el.tagName==='SELECT'){const option=[...el.options].find(x=>x.textContent===answer);if(!option)throw new Error(`Answer unavailable: ${label}`);el.value=option.value;}
      else {const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(el,String(answer));}
      el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));filled.push(el);
    }
    if(!attached||document.querySelector('input:invalid,textarea:invalid,select:invalid'))throw new Error('Required fields or resume incomplete');
    const buttons=[...document.querySelectorAll('button,input[type=submit]')].filter(x=>/^submit application$/i.test((x.textContent||x.value).trim()));
    if(buttons.length!==1)throw new Error('Standard submit control not found');
    if(autoSubmit){await send({type:'submitting'});buttons[0].click();watch(20);return;}
    // Review mode: stop here. The extension never clicks Submit; it shows what the form will send and waits for the person.
    await send({type:'review'});
    const panel=reviewPanel(buttons[0],filled,async()=>{await send({type:'skip'});});
    let sent=false;
    const submitted=async()=>{if(sent)return;sent=true;panel.submitted();try{await send({type:'submitting'});watch(300);}catch{/* the queue may have ended this application */}};
    // A form's submit event fires only after the browser's own validation passes; a button outside a form reports its click.
    if(buttons[0].form)buttons[0].form.addEventListener('submit',submitted,{capture:true});
    else buttons[0].addEventListener('click',submitted,{capture:true});
  }catch(error){if(started)try{await chrome.runtime.sendMessage({type:'result',success:false,note:error.message});}catch{/* Keep durable reservation on interruption. */}}
})();

// What the form will send, labelled the way the employer labels it, refreshed when the person edits a field. A shadow
// root keeps page styles out. It shows only what the form already holds; its buttons ignore clicks not made by a person.
function reviewPanel(submit,fields,skip){
  const host=document.createElement('evolve-jobs-review');
  host.style.cssText='all:initial;position:fixed;top:16px;right:16px;z-index:2147483647';
  const root=host.attachShadow({mode:'open'});
  root.innerHTML=`<style>
    .box{box-sizing:border-box;width:min(380px,calc(100vw - 32px));max-height:calc(100vh - 32px);overflow:auto;background:#0c1117;color:#edf2ef;border:1px solid #b9ed95;border-radius:12px;padding:18px;font:14px/1.5 system-ui,sans-serif;box-shadow:0 10px 40px #0008}
    h2{font-size:16px;margin:0 0 6px}p{margin:0 0 10px;color:#c6d3d6}dl{margin:0 0 12px}dt{font-size:12px;color:#a6b6ba;margin-top:8px}dd{margin:0;overflow-wrap:anywhere;white-space:pre-wrap}
    button{font:inherit;font-weight:650;border-radius:7px;padding:9px 12px;cursor:pointer;margin:4px 6px 0 0}.go{background:#b9ed95;color:#142115;border:0}.skip{background:transparent;color:#edf2ef;border:1px solid #40545e}
    .small{font-size:12px;color:#a6b6ba}.min .body{display:none}</style>
    <section class="box" role="dialog" aria-labelledby="t"><h2 id="t">Review before you send</h2><div class="body">
    <p>Evolve Jobs filled this form. Nothing has been sent. Check every answer, then click <strong>Submit application</strong> on the form yourself.</p>
    <dl id="list"></dl>
    <button class="go" type="button">Go to the Submit button</button><button class="skip" type="button">Skip this job</button>
    <p class="small">You can change any answer on the form first. Skipping closes this tab and sends nothing.</p></div>
    <button class="skip" id="hide" type="button">Hide</button></section>`;
  const list=root.getElementById('list');
  const labelOf=el=>(el.labels?.[0]?.textContent||el.closest('.application-question')?.querySelector('.application-label')?.textContent||el.getAttribute('aria-label')||el.name||'Field').trim();
  const valueOf=el=>el.type==='file'?[...el.files].map(f=>`${f.name} (attached)`).join(', ')||'No file':el.tagName==='SELECT'?el.selectedOptions[0]?.textContent||'':el.value;
  const render=()=>{list.replaceChildren(...fields.flatMap(el=>{const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=labelOf(el).replace(/\s*\*$/,'');dd.textContent=valueOf(el)||'(blank)';return [dt,dd];}));};
  render();
  for(const el of fields){el.addEventListener('input',render);el.addEventListener('change',render);}
  root.querySelector('.go').addEventListener('click',event=>{if(!event.isTrusted)return;submit.scrollIntoView({block:'center'});submit.focus();});
  root.querySelector('.skip:not(#hide)').addEventListener('click',async event=>{if(!event.isTrusted)return;event.target.disabled=true;try{await skip();}catch(error){event.target.disabled=false;root.querySelector('p').textContent=error.message;}});
  root.getElementById('hide').addEventListener('click',()=>{const box=root.querySelector('.box');box.classList.toggle('min');root.getElementById('hide').textContent=box.classList.contains('min')?'Show':'Hide';});
  document.documentElement.append(host);
  return {submitted(){root.getElementById('t').textContent='You submitted this form';root.querySelector('p').textContent='These are the answers you sent. Evolve Jobs recorded it and will not send this application again.';for(const button of root.querySelectorAll('.go,.skip:not(#hide)'))button.remove();root.querySelector('.small').remove();}};
}
