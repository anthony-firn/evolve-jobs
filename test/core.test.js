import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateSecretKey} from 'nostr-tools';
import {normalize, assess, parsePublicJob, discover, decode} from '../src/core.js';
import {regionMatchers} from '../src/pay.js';
import {makeEvent, readEvent} from '../src/network.js';
import {Ledger} from '../src/worker.js';
const now=Date.now();
const policy={minAnnual:100000,currency:'USD',titleTerms:['engineer'],requiredTerms:['javascript'],excludedTerms:['clearance'],remoteOnly:true,locations:['United States']};
const fixture={id:'abc-123',text:'Software engineer',descriptionPlain:'JavaScript experience',categories:{location:'United States'},workplaceType:'remote',salaryRange:{min:120000,max:160000,interval:'per-year-salary',currency:'USD'}};
const job=()=>normalize('example',fixture,now);
test('salary floor uses the lower bound, known annual interval and exact currency',()=>{
  assert.equal(assess(job(),policy,now).eligible,true);
  for(const patch of [{salaryMin:90000,salaryMax:200000,payTiers:[]},{salaryMin:null,payTiers:[]},{currency:'CAD',payTiers:[]},{fetchedAt:now-86400001},{remote:false},{location:'Canada'},{description:'Python only'},{description:'JavaScript security clearance'}])assert.equal(assess({...job(),...patch},policy,now).eligible,false,JSON.stringify(patch));
  for(const interval of ['per-hour','per-hour-wage','per-month','per-month-salary',undefined])assert.equal(normalize('example',{...fixture,salaryRange:{...fixture.salaryRange,interval}}).salaryMin,null);
});
test('a listing that misses the pay floor says why: below your minimum, another currency, not stated or not readable',()=>{
  const result=patch=>assess({...job(),payTiers:[],...patch},policy,now),none={salaryMin:null,salaryMax:null,currency:null};
  assert.deepEqual(result({salaryMin:85000,salaryMax:95000}).reasons,['Pay is below your minimum']);
  assert.deepEqual(result({salaryMin:90000,salaryMax:110000,currency:'EUR'}).reasons,['Pay is in another currency (pay in EUR, not compared with USD)']);
  assert.deepEqual(result(none).reasons,['Annual base pay not stated']);
  assert.deepEqual(result({...none,payUnread:true}).reasons,['Pay could not be read']);
  // Pay that is not there or not readable is shown for review; pay that was read and is too low, or in another currency, is not.
  assert.deepEqual([none,{...none,payUnread:true},{salaryMin:85000,salaryMax:95000},{salaryMin:90000,currency:'EUR'}].map(x=>result(x).review),[true,true,false,false]);
});
test('normalization never trusts remote URLs or profile properties',()=>{
  const j=normalize('example',{...fixture,applyUrl:'https://evil.test',profile:{email:'private'}});
  assert.equal(j.applyUrl,'https://jobs.lever.co/example/abc-123/apply');
  assert.equal(j.profile,undefined);
  assert.equal(parsePublicJob({...j,url:'javascript:alert(1)'}).url,j.url);
  assert.throws(()=>parsePublicJob({...j,board:'../bad'}));
});
test('signed listing protocol rejects tampering and strips private data',()=>{
  const event=makeEvent({...job(),profile:{email:'secret'},resume:'private'},generateSecretKey());
  assert.equal(readEvent(event).id,job().id);
  assert.equal(event.content.includes('secret'),false);
  assert.throws(()=>readEvent({...event,content:event.content+' '}));
});
test('relayed listings are marked relayed, keep the claimed company for display next to the board, and keep the mark through export and import',()=>{
  const key=generateSecretKey();
  const forged=readEvent(makeEvent({...job(),company:'Google'},key));
  assert.equal(forged.relayed,true);assert.equal(forged.board,'example');assert.equal(forged.company,'Google');
  assert.equal(parsePublicJob(JSON.parse(JSON.stringify(forged))).relayed,true,'survives export and import');
  assert.equal(JSON.parse(makeEvent(forged,key).content).relayed,undefined,'the mark is local and never republished');
  assert.equal(job().relayed,undefined);
});
test('relayed or imported listings cap title and company length',()=>{
  const j=parsePublicJob({...job(),title:'T'.repeat(5000),company:'C'.repeat(5000)});
  assert.equal(j.title.length,300);assert.equal(j.company.length,100);
});
test('worker discovers source jobs and exposes source failures',async()=>{
  const rows=await discover('example',async url=>{assert.match(url,/api.lever.co/);return {ok:true,json:async()=>[fixture]};});
  assert.equal(rows[0].id,job().id);
  await assert.rejects(()=>discover('example',async()=>({ok:false,status:429})),/429/);
});
test('application reservations prevent duplicates, preserve uncertain attempts and enforce daily limits',()=>{
  const ledger=new Ledger(':memory:');
  ledger.reserve('one',2,now);
  ledger.status('one','uncertain','Check employer');
  assert.throws(()=>ledger.reserve('one',2,now),/Already attempted/);
  ledger.reserve('two',2,now);
  assert.throws(()=>ledger.reserve('three',2,now),/Daily/);
  assert.equal(ledger.all().length,2);
  ledger.close();
});
test('lookups by text from a listing or a config use own keys only',()=>{
  assert.equal(decode('&constructor;&amp;&valueof;&lt;'),'&constructor;&&valueof;<');
  const regions=regionMatchers(['constructor','toString','__proto__']);
  assert.deepEqual([regions.state.length,regions.metro.length],[0,3]);
});
