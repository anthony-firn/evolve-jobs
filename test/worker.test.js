import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {normalize} from '../src/core.js';
import {Ledger, apply} from '../src/worker.js';
const post={id:'fixture',text:'Software engineer',descriptionPlain:'javascript',categories:{location:'United States'},workplaceType:'remote',salaryRange:{min:120000,max:140000,currency:'USD',interval:'per-year-salary'}};
const policy={minAnnual:100000,currency:'USD',titleTerms:['engineer'],requiredTerms:['javascript'],excludedTerms:[],locations:['United States'],remoteOnly:true};
const config=extra=>({policy,profile:{name:'Test Person',email:'test@example.com',resume:new URL('../LICENSE',import.meta.url).pathname,answers:{}},automation:{enabled:true,employers:['fixture'],maxPerDay:5,confirmTruthfulProfile:true,...extra}});
// A Lever-shaped form that posts back to its own address, like the real one. Every request is intercepted; nothing leaves the test.
const FORM='<form method="post"><label>Name<input name="name" required></label><label>Email<input type="email" name="email" required></label><label>Resume<input type="file" name="resume" required></label><button type="submit">Submit application</button></form>';
async function run(t,id,extra,act){
  const realFetch=globalThis.fetch;
  globalThis.fetch=async()=>new Response(JSON.stringify([{...post,id}]),{headers:{'content-type':'application/json'}});
  t.after(()=>{globalThis.fetch=realFetch;});
  const ledger=new Ledger(':memory:');let posts=0,browser;
  let opened;const page=new Promise(resolve=>{opened=resolve;});
  const launch=async()=>{
    browser=await chromium.launch({headless:true});
    const newPage=browser.newPage.bind(browser);
    browser.newPage=async(...args)=>{const p=await newPage(...args);await p.route('https://jobs.lever.co/**',route=>{if(route.request().method()==='POST'){posts++;return route.fulfill({contentType:'text/html',body:'<p>Thank you for applying</p>'});}return route.fulfill({contentType:'text/html',body:FORM});});opened(p);return p;};
    return browser;
  };
  try{
    const result=apply(normalize('fixture',{...post,id}),config(extra),ledger,launch,{log:()=>{},reviewMinutes:1});
    await act(await page,ledger,()=>posts);
    return {result:await result,row:ledger.all()[0],posts};
  }finally{ledger.close();await browser?.close();}
}
const status=async(ledger,want)=>{for(let i=0;i<100;i++){if(ledger.all()[0]?.status===want)return;await new Promise(r=>setTimeout(r,50));}throw new Error(`never reached ${want}`);};
test('worker fills the form and waits; the person\'s click on Submit sends it',{timeout:30000},async t=>{
  const {result,row,posts}=await run(t,'review',{},async(page,ledger,count)=>{
    await status(ledger,'review');
    await page.waitForTimeout(1500);
    assert.equal(count(),0,'nothing is sent while waiting for review');
    assert.equal(await page.locator('[name=email]').inputValue(),'test@example.com');
    await page.getByRole('button',{name:'Submit application'}).click();
  });
  assert.equal(result,'submitted');assert.equal(row.status,'submitted');assert.equal(posts,1);
});
test('worker sends nothing when the review window is closed',{timeout:30000},async t=>{
  const {result,row,posts}=await run(t,'closed',{},async(page,ledger)=>{await status(ledger,'review');await page.close();});
  assert.equal(result,'not-sent');assert.equal(row.status,'needs-review');assert.match(row.note,/sent nothing/);assert.equal(posts,0);
});
test('worker submits by itself only with autoSubmit: true',{timeout:30000},async t=>{
  const {result,row,posts}=await run(t,'auto',{autoSubmit:true},async()=>{});
  assert.equal(result,'submitted');assert.equal(row.status,'submitted');assert.equal(posts,1);
  await assert.rejects(()=>apply(normalize('fixture',post),config({autoSubmit:'yes'}),null,()=>{throw new Error('must not launch');}),/autoSubmit must be true or false/);
});
