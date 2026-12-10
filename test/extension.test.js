import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {normalize} from '../src/core.js';
const post={id:'fixture',text:'Software engineer',descriptionPlain:'javascript',categories:{location:'United States'},workplaceType:'remote',salaryRange:{min:120000,max:140000,currency:'USD',interval:'per-year-salary'}};
const policy={minAnnual:100000,currency:'USD',titleTerms:['engineer'],requiredTerms:['javascript'],excludedTerms:[],locations:['United States'],remoteOnly:true};
const profile={name:'Fixture Person',email:'fixture@example.com',answers:{'Why this team?':'I like the product.'},resume:{name:'fixture.pdf',type:'application/pdf',data:Buffer.from('%PDF-1.4 fixture').toString('base64')}};
async function launch(){
  const dir=await mkdtemp(path.join(tmpdir(),'evolve-jobs-ext-'));
  const extension=path.resolve('dist/extension');
  const context=await chromium.launchPersistentContext(dir,{channel:'chromium',headless:true,args:[`--disable-extensions-except=${extension}`,`--load-extension=${extension}`]});
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:15000});
  const panel=await context.newPage();await panel.goto(`chrome-extension://${new URL(worker.url()).host}/panel.html`);await panel.waitForSelector('body[data-ready]');
  const state=()=>worker.evaluate(async()=>(await chrome.storage.local.get('state')).state);
  return {context,worker,panel,state,close:async()=>{await context.close();await rm(dir,{recursive:true,force:true});}};
}
test('opt-in automatic submit: submits the fixture only after local authorization and keeps a durable duplicate reservation',{timeout:45000},async()=>{
  const {context,worker,panel,state:read,close}=await launch();
  try{
    // Every employer request is intercepted. No application leaves this test.
    await context.route('https://api.lever.co/**',route=>route.fulfill({json:[post,{...post,id:'low',salaryRange:{...post.salaryRange,min:90000}},{...post,id:'consent'}]}));
    await context.route('https://jobs.lever.co/**',route=>route.fulfill({contentType:'text/html',body:(route.request().url().includes('/consent/')?'<label><input type=checkbox required>Consent</label>':'')+'<label>Name<input name="name" required></label><label>Email<input type="email" name="email" required></label><label>Resume<input type="file" name="resume" required></label><button id="submit">Submit application</button><div id="confirmation"></div><script>document.querySelector("#submit").onclick=()=>{document.querySelector("#confirmation").textContent="Thank you for applying"}</script>'}));
    const settings={truthful:true,autoSubmit:true,employers:['fixture'],maxPerDay:3,plan:{version:1,policy,jobs:[normalize('fixture',{...post,id:'low'}),normalize('fixture',post),normalize('fixture',{...post,id:'consent'})]},profile:{...profile,answers:{}}};
    await worker.evaluate(async settings=>chrome.storage.local.set({settings}),settings);
    await panel.locator('#start').click();
    await panel.waitForFunction(()=>document.querySelector('#history').textContent.includes('submitted'),null,{timeout:20000});
    await panel.waitForFunction(()=>document.querySelector('#history').textContent.includes('No unattempted matching roles'));
    let state=await read();
    assert.equal(state.history.length,2);assert.equal(state.history[0].status,'submitted');assert.equal(state.history[1].status,'needs-review');assert.match(state.history[1].note,/Consent/);assert.equal(state.history.some(x=>x.id.endsWith(':low')),false);
    await panel.evaluate(()=>{document.querySelector('#status').textContent='';});
    await panel.locator('#start').click();
    await panel.waitForFunction(()=>document.querySelector('#status').textContent.startsWith('Queue started'));
    for(let i=0;i<100;i++){if(!(await read())?.running)break;await panel.waitForTimeout(100);}
    state=await read();
    assert.equal(state.history.length,2);
  }finally{await close();}
});
test('review by default: fills the form, shows what it will send and waits; only the person\'s click submits',{timeout:60000},async()=>{
  const {context,worker,panel,state:read,close}=await launch();
  try{
    const ids=['fixture','skipme','closeme'];
    await context.route('https://api.lever.co/**',route=>route.fulfill({json:ids.map(id=>({...post,id}))}));
    // A real <form>: its submit event fires only after browser validation passes. The page counts every submission.
    await context.route('https://jobs.lever.co/**',route=>route.fulfill({contentType:'text/html',body:'<form id="application"><label>Name<input name="name" required></label><label>Email<input type="email" name="email" required></label><label>Resume<input type="file" name="resume" required></label><div class="application-question"><div class="application-label">Why this team?</div><textarea name="why" required></textarea></div><button id="submit" type="submit">Submit application</button></form><div id="confirmation"></div><script>window.submits=0;document.querySelector("#application").onsubmit=e=>{e.preventDefault();window.submits++;document.querySelector("#confirmation").textContent="Thank you for applying"}</script>'}));
    const settings={truthful:true,employers:['fixture'],maxPerDay:5,plan:{version:1,policy,jobs:ids.map(id=>normalize('fixture',{...post,id}))},profile};
    await worker.evaluate(async settings=>chrome.storage.local.set({settings}),settings);
    await panel.locator('#start').click();
    await panel.waitForFunction(()=>document.querySelector('#status').textContent.includes('waits for you to review'));
    const employerTab=async id=>{for(let i=0;i<100;i++){const page=context.pages().find(p=>p.url().includes(`/${id}/apply`));if(page)return page;await panel.waitForTimeout(100);}throw new Error(`No tab for ${id}`);};
    const waitFor=async(id,status)=>{for(let i=0;i<150;i++){const entry=(await read())?.history.find(x=>x.id.endsWith(`:${id}`));if(entry?.status===status)return entry;await panel.waitForTimeout(100);}throw new Error(`${id} never reached ${status}`);};

    // 1. Filled and stopped: nothing sent, the panel lists every value the form will send.
    let page=await employerTab('fixture');
    await waitFor('fixture','review');
    await page.waitForTimeout(2000);
    assert.equal(await page.evaluate(()=>window.submits),0);
    assert.equal((await waitFor('fixture','review')).status,'review');
    const review=page.locator('evolve-jobs-review');
    await review.locator('dl').waitFor();
    const shown=await review.locator('dl').textContent();
    for(const value of ['Fixture Person','fixture@example.com','fixture.pdf (attached)','I like the product.'])assert.ok(shown.includes(value),`review panel shows ${value}`);
    assert.match(await panel.locator('#waiting').textContent(),/Waiting for your review: .*\/fixture\/apply/);
    // An edit on the form shows up in the panel before sending.
    await page.locator('[name=name]').fill('Fixture P. Person');
    assert.match(await review.locator('dl').textContent(),/Fixture P\. Person/);
    // A script on the page cannot use the panel's buttons.
    await page.evaluate(()=>document.querySelector('evolve-jobs-review').shadowRoot.querySelector('.skip').click());
    await page.waitForTimeout(300);
    assert.equal((await waitFor('fixture','review')).status,'review');
    // The person clicks the employer's own Submit button.
    await page.locator('#submit').click();
    const sent=await waitFor('fixture','submitted');
    assert.equal(await page.evaluate(()=>window.submits),1);
    assert.match(sent.note,/confirmation/);

    // 2. The next match opens for review; Skip sends nothing and closes the tab.
    page=await employerTab('skipme');
    await waitFor('skipme','review');
    await page.locator('evolve-jobs-review').getByRole('button',{name:'Skip this job'}).click();
    const skipped=await waitFor('skipme','skipped');
    assert.match(skipped.note,/nothing was sent/);
    for(let i=0;i<50&&!page.isClosed();i++)await panel.waitForTimeout(100);
    assert.equal(page.isClosed(),true);

    // 3. Closing a tab under review sends nothing and lets the queue finish.
    page=await employerTab('closeme');
    await waitFor('closeme','review');
    assert.equal(await page.evaluate(()=>window.submits),0);
    await page.close();
    const closed=await waitFor('closeme','needs-review');
    assert.match(closed.note,/sent nothing/);
    await panel.waitForFunction(()=>document.querySelector('#history').textContent.includes('No unattempted matching roles'));
    const state=await read();
    assert.deepEqual(state.history.map(x=>x.status),['submitted','skipped','needs-review']);
    assert.equal(state.active,null);
  }finally{await close();}
});
test('panel saves the submit setting off unless it is ticked',{timeout:30000},async()=>{
  const {panel,worker,close}=await launch();
  try{
    assert.equal(await panel.locator('[name=autoSubmit]').isChecked(),false);
    const base={truthful:true,employers:['fixture'],maxPerDay:3,plan:{version:1,policy,jobs:[]},profile};
    // The background rejects anything but a real boolean, so a stray value cannot switch automatic submit on.
    const result=await panel.evaluate(async settings=>chrome.runtime.sendMessage({type:'save',settings}),{...base,autoSubmit:'yes'});
    assert.match(result.error,/Invalid submit setting/);
    assert.equal((await worker.evaluate(async()=>(await chrome.storage.local.get('settings')).settings)),undefined);
  }finally{await close();}
});
