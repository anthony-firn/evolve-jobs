import {test, describe, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import path from 'node:path';
// The policy the site is deployed with, read from the built _headers file.
const CSP=(await readFile('dist/site/_headers','utf8')).match(/^\s*Content-Security-Policy: (.+)$/m)[1];
test('the site CSP keeps every directive it ships with, so loosening or adding one fails here',()=>{
  assert.deepEqual(CSP.split(';').map(d=>d.trim().split(/\s+/).join(' ')),[
    "default-src 'self'","script-src 'self' 'wasm-unsafe-eval'","worker-src 'self'","style-src 'self'",
    "connect-src 'self' https://api.lever.co https://boards-api.greenhouse.io https://api.ashbyhq.com https://hn.algolia.com https://hacker-news.firebaseio.com wss:",
    "object-src 'none'","base-uri 'none'","form-action 'none'","require-trusted-types-for 'script'","trusted-types jobs-sw",
  ]);
});
const serve=async(csp=CSP)=>{
  const root=path.resolve('dist/site');
  const server=createServer(async(req,res)=>{
    try{const rel=new URL(req.url,'http://localhost').pathname;const file=path.join(root,rel==='/'?'index.html':rel);if(!file.startsWith(root+'/'))throw new Error('Path');const body=await readFile(file);res.setHeader('Content-Type',({'.js':'text/javascript','.css':'text/css','.wasm':'application/wasm','.html':'text/html','.webmanifest':'application/manifest+json'})[path.extname(file)]||'application/octet-stream');res.setHeader('Content-Security-Policy',csp);res.end(body);}catch{res.writeHead(404).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return server;
};
test('browser loads WASM under the site CSP, searches direct employer fixtures and stores rules locally',async()=>{
  const server=await serve();
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
    let employerRequests=0;
    await page.route('https://api.lever.co/**',route=>{employerRequests++;return route.fulfill({headers:{'access-control-allow-origin':'*'},json:[{id:'fixture',text:'Engineer <img src=x onerror=alert(1)>',descriptionPlain:'javascript',categories:{location:'United States'},workplaceType:'remote',salaryRange:{min:120000,max:140000,currency:'USD',interval:'per-year-salary'}}]});});
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.locator('#example').click();await page.waitForFunction(()=>document.querySelector('#count').textContent.startsWith('1 rule matches'));
    assert.equal(employerRequests,0);
    await page.locator('#boards').fill('fixture');await page.locator('#discover').click();
    await page.waitForFunction(()=>document.querySelector('#status').textContent.startsWith('Fetched 1'));
    assert.equal(await page.locator('#listings img').count(),0);
    assert.equal(employerRequests,1);
    // Greenhouse and Ashby fetches must also pass the real CSP (cross-origin, mocked responses).
    const cors={'access-control-allow-origin':'*'};let gh=0,ash=0;
    await page.route('https://boards-api.greenhouse.io/**',route=>{gh++;return route.fulfill({headers:cors,json:{jobs:[{id:4726569006,title:'Engineer',location:{name:'Remote - USA'},offices:[],content:'text',pay_input_ranges:[{min_cents:16500000,max_cents:21000000,currency_type:'USD',title:'Base Salary Range',blurb:''}]}]}});});
    await page.route('https://api.ashbyhq.com/**',route=>{ash++;return route.fulfill({headers:cors,json:{jobs:[{id:'df2fe05d-1111-4222-8333-944455556666',title:'Backend Engineer',location:'Americas',isListed:true,isRemote:true,workplaceType:'Remote',descriptionPlain:'x',compensation:{summaryComponents:[{compensationType:'Salary',interval:'1 YEAR',currencyCode:'USD',minValue:170000,maxValue:220000}]}}]}});});
    await page.locator('#boards').fill('greenhouse:acme');await page.locator('#discover').click();
    await page.waitForFunction(()=>document.querySelector('#status').textContent.startsWith('Fetched 1'));
    await page.locator('#boards').fill('ashby:acme');await page.locator('#discover').click();
    await page.waitForFunction(()=>document.querySelector('#status').textContent.startsWith('Fetched 1'));
    for(let i=0;i<50&&(gh<1||ash<1);i++)await page.waitForTimeout(100);
    assert.equal(gh,1);assert.equal(ash,1);assert.equal(await page.locator('#listings').textContent().then(t=>/Failed to fetch/.test(t)),false);assert.doesNotMatch(await page.locator('#status').textContent(),/Failed|CSP/i);
    await page.locator('[name=minAnnual]').fill('200000');await page.locator('#rules button').click();
    assert.match(await page.locator('#count').textContent(),/^0 rule matches/);
    await page.reload();assert.equal(await page.locator('[name=minAnnual]').inputValue(),'200000');
    assert.deepEqual(errors,[]);
    // Trusted Types: no plain string reaches an HTML or script URL sink, and no second or other policy can be made.
    assert.deepEqual(await page.evaluate(async()=>{const r=[];for(const f of [()=>{document.createElement('div').innerHTML='<b>x</b>';},()=>navigator.serviceWorker.register('./service-worker.js'),()=>trustedTypes.createPolicy('jobs-sw',{createScriptURL:x=>x}),()=>trustedTypes.createPolicy('other',{createScriptURL:x=>x})]){try{await f();r.push('allowed');}catch(e){r.push(e.name);}}return r;}),['TypeError','TypeError','TypeError','TypeError']);
    await page.evaluate(()=>navigator.serviceWorker.ready);await page.reload();
    await page.context().setOffline(true);await page.reload();
    await page.locator('#example').click();assert.match(await page.locator('#status').textContent(),/Fictional example/);
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});

test('Hacker News source groups posts without pay for review, renders text only and is never shared',async()=>{
  const server=await serve(),browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
    const cors={'access-control-allow-origin':'*'};
    const post=(id,text)=>({id,type:'comment',time:Math.floor(Date.now()/1000)-3600,text});
    await page.route('https://hn.algolia.com/**',route=>route.fulfill({headers:cors,json:{hits:[{objectID:'900',title:'Ask HN: Who is hiring? (December 2026)'}]}}));
    await page.route('https://hacker-news.firebaseio.com/**',route=>{const id=Number(new URL(route.request().url()).pathname.match(/(\d+)\.json/)[1]);
      const items={900:{id:900,kids:[1,2,3]},
        1:post(1,'Acme Test | Backend Engineer | REMOTE (US) | $150k-$190k<p>We write &lt;img src=x onerror=alert(1)&gt; things. <a href="https://example.test/jobs">https://example.test/...</a>'),
        2:post(2,'Beta Test | Backend Engineer | REMOTE (US) | Full-time<p>No pay posted here.'),
        3:post(3,'Gamma Test | Backend Engineer | REMOTE (US) | $90k-$100k')};
      return route.fulfill({headers:cors,json:items[id]});});
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.locator('[name=minAnnual]').fill('120000');await page.locator('[name=titleTerms]').fill('engineer');
    await page.locator('[name=requiredTerms]').fill('test');await page.locator('[name=excludedTerms]').fill('nothing');
    await page.locator('[name=locations]').fill('United States');
    await page.locator('#rules button').click();
    await page.locator('#hn-month').fill('2026-12');await page.locator('#discover-hn').click();
    await page.waitForFunction(()=>document.querySelector('#status').textContent.startsWith('Ask HN'));
    assert.equal(await page.locator('#listings img').count(),0);
    assert.match(await page.locator('#listings').textContent(),/Needs review \(pay not posted or not read\)/);
    assert.equal(await page.locator('#listings .job').count(),3);
    assert.match(await page.locator('#listings pre').first().textContent(),/<img src=x onerror=alert\(1\)>/);
    assert.match(await page.locator('#listings').textContent(),/Posted \d/);
    assert.equal(await page.locator('#listings a[href="https://example.test/jobs"]').count(),1,'a thread loaded in this session links its first link');
    // Share never sends HN posts: with only HN listings loaded there is nothing to share.
    await page.locator('summary',{hasText:'Discover through Nostr relays'}).click();await page.locator('#share').click();
    await page.waitForFunction(()=>document.querySelector('#status').textContent.startsWith('Tick the box'));
    await page.locator('#share-ack').check();await page.locator('#share').click();
    await page.waitForFunction(()=>document.querySelector('#status').textContent.startsWith('Find matching employer listings'));
    // A forged imported HN listing gets no outbound link: its contact is plain text.
    const forged={version:1,id:'hn:900:777',provider:'hn',board:'900',postingId:'777',title:'Engineer',company:'Forged Test',location:'Remote (US)',remote:true,description:'test',salaryMin:300000,salaryMax:350000,currency:'USD',fetchedAt:Date.now(),postedAt:Date.now(),lowConfidence:false,contact:'https://evil.example/apply-here'};
    await page.locator('#import').setInputFiles({name:'jobs.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify([forged]))});
    await page.waitForFunction(()=>document.querySelector('#listings').textContent.includes('Forged Test'));
    assert.equal(await page.locator('#listings a[href*="evil.example"]').count(),0);
    assert.match(await page.locator('#listings').textContent(),/https:\/\/evil\.example\/apply-here/);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});

test('Check a posting works under the real CSP with mocked employer responses, shows dated fields and hides old postings',async()=>{
  const server=await serve(),browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
    const cors={'access-control-allow-origin':'*'},ago=n=>new Date(Date.now()-n*86400000).toISOString();
    const requested=[];
    await page.route('https://boards-api.greenhouse.io/**',route=>{requested.push(route.request().url());return route.fulfill({headers:cors,json:{jobs:[
      {id:111,title:'Staff Engineer <img src=x onerror=alert(1)>',first_published:ago(200.5),updated_at:ago(2),location:{name:'Remote - USA'},offices:[],content:'javascript',pay_input_ranges:[]},
      {id:222,title:'Staff Engineer <img src=x onerror=alert(1)>',first_published:ago(5),updated_at:ago(5),location:{name:'Remote - USA'},offices:[],content:'javascript',pay_input_ranges:[]}]}});});
    await page.route('https://jobs.lever.co/**',route=>route.abort());
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.locator('#check-url').fill('https://evil.test/jobs.lever.co/acme/abc');await page.locator('#check').click();
    assert.match(await page.locator('#check-result').textContent(),/Not a supported posting link/);
    assert.equal(requested.length,0,'a rejected link makes no request');
    await page.locator('#check-url').fill('https://job-boards.greenhouse.io/acme/jobs/111');await page.locator('#check').click();
    await page.waitForFunction(()=>/^Live/.test(document.querySelector('#check-result').textContent));
    const text=await page.locator('#check-result').textContent();
    assert.match(text,/\[first_published\]/);assert.match(text,/\[updated_at\]/);
    assert.match(text,/Open 90\+ days: posted 200 days ago/);assert.match(text,/Updated recently but posted long ago/);assert.match(text,/\(UTC\)/);assert.match(text,/No pay in the API's pay field/);
    assert.match(text,/same title at this company: 1 at the same location, 0 at other locations/);
    assert.equal(await page.locator('#check-result img').count(),0);
    assert.equal(requested.length,1);assert.match(requested[0],/boards\/acme\/jobs/);
    await page.locator('#check-url').fill('https://boards.greenhouse.io/acme/jobs/999');await page.locator('#check').click();
    await page.waitForFunction(()=>/^Not found/.test(document.querySelector('#check-result').textContent));
    // Listings show their age and field name; the age rule hides old ones, and is off until set.
    await page.locator('[name=minAnnual]').fill('1');await page.locator('[name=titleTerms]').fill('engineer');await page.locator('[name=requiredTerms]').fill('javascript');
    await page.locator('#boards').fill('greenhouse:acme');await page.locator('#discover').click();
    await page.waitForFunction(()=>document.querySelector('#status').textContent.startsWith('Fetched 2'));
    const list=await page.locator('#listings').textContent();
    assert.match(list,/Posted .*\(200 days ago\) \| from the employer's first_published field/);
    assert.match(await page.locator('#listings .job p.small[title]').first().getAttribute('title'),/Greenhouse first_published/);
    await page.locator('[name=maxAgeDays]').fill('90');await page.locator('#rules button').click();
    assert.match(await page.locator('#listings').textContent(),/Posted over 90 days ago/);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});
test('saved rules are in the form as soon as the page loads, even while the matcher is still downloading',async()=>{
  const server=await serve();
  const browser=await chromium.launch({headless:true});
  try{
    const page=await (await browser.newContext({serviceWorkers:'block'})).newPage(); // the service worker would answer the matcher request from its cache
    const url=`http://127.0.0.1:${server.address().port}/`;
    await page.goto(url);
    await page.locator('[name=minAnnual]').fill('200000');await page.locator('#rules button').click();
    // A slow matcher download used to leave the defaults in the form (and no submit handler) until it finished.
    await page.route('**/matcher.wasm',async route=>{await new Promise(r=>setTimeout(r,1500));await route.continue();});
    await page.reload();
    assert.equal(await page.locator('[name=minAnnual]').inputValue(),'200000');
    // Pressing the button before the matcher is ready must not navigate the page away.
    await page.locator('#rules button').click();
    assert.equal(page.url(),url);
    await page.waitForFunction(()=>document.querySelector('#count').textContent.includes('listings'));
    assert.equal(await page.locator('[name=minAnnual]').inputValue(),'200000');
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});
test('a host CSP that does not allow the jobs-sw policy loses only the service worker',async()=>{
  const other=CSP.replace(/trusted-types jobs-sw(?=;|$)/,"trusted-types 'none'");
  assert.notEqual(other,CSP);
  const server=await serve(other),browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction(()=>document.querySelector('#count').textContent.includes('listings'));
    // The share button is wired up after the service worker code, so it shows whether the module ran to the end.
    await page.locator('summary',{hasText:'Discover through Nostr relays'}).click();await page.locator('#share').click();
    await page.waitForFunction(()=>document.querySelector('#status').textContent.startsWith('Tick the box'));
    assert.equal(await page.evaluate(()=>navigator.serviceWorker.getRegistrations().then(r=>r.length)),0);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});
// What first-time visitors ran into (a phone and a keyboard-only round): one browser and server for these checks.
describe('first visit on a phone or by keyboard',()=>{
  const PHONE={width:390,height:844},DESKTOP={width:1280,height:800};
  let server,browser,url;
  before(async()=>{server=await serve();browser=await chromium.launch({headless:true});url=`http://127.0.0.1:${server.address().port}/`;});
  after(async()=>{await browser.close();await new Promise(resolve=>server.close(resolve));});
  // A fresh page with its own storage and no service worker, once the matcher has rendered the list.
  const withPage=(viewport,fn)=>async()=>{
    const context=await browser.newContext({viewport,serviceWorkers:'block'}),page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
    try{await page.goto(url);await page.waitForFunction(()=>document.querySelector('#count').textContent.includes('rule matches'));await fn(page);assert.deepEqual(errors,[]);}
    finally{await context.close();}
  };
  const inView=async locator=>{const box=await locator.boundingBox(),height=locator.page().viewportSize().height;return !!box&&box.y>=0&&box.y+box.height<=height;};
  test('saving the search rules says so next to the button, on screen on a phone',withPage(PHONE,async page=>{
    await page.locator('[name=minAnnual]').fill('130000');await page.locator('#rules button[type=submit]').click();
    await page.waitForFunction(()=>/saved/.test(document.querySelector('#rules-status')?.textContent),null,{timeout:3000});
    assert.equal(await page.locator('#rules-status').textContent(),'Search rules saved in this browser.');
    assert.equal(await page.locator('#rules-status').getAttribute('role'),'status');
    assert.ok(await inView(page.locator('#rules-status')),'the confirmation is on screen where Save was pressed');
  }));
  test('search rules are saved as they are typed, without pressing Save; a value that would not work is not saved',withPage(DESKTOP,async page=>{
    const status=()=>page.locator('#rules-status').textContent(),pay=()=>page.locator('[name=minAnnual]').inputValue();
    await page.locator('[name=minAnnual]').fill('130000');await page.waitForTimeout(1000);await page.reload();assert.equal(await pay(),'130000');
    await page.locator('[name=minAnnual]').fill('135000');
    await page.waitForFunction(()=>document.querySelector('#rules-status')?.textContent==='Search rules saved in this browser.',null,{timeout:3000});
    await page.locator('[name=minAnnual]').fill('140000');await page.reload(); // reloading straight after typing keeps it too
    assert.equal(await pay(),'140000');
    await page.locator('[name=minAnnual]').fill('');
    await page.waitForFunction(()=>/^Not saved yet/.test(document.querySelector('#rules-status')?.textContent),null,{timeout:3000});
    assert.equal(await status(),'Not saved yet. Check Minimum annual pay.');
    await page.locator('[name=minAnnual]').fill('140000');await page.locator('[name=remoteOnly]').uncheck();await page.locator('[name=locations]').fill('');
    await page.waitForFunction(()=>document.querySelector('#rules-status')?.textContent==='Not saved yet. Tick Remote roles only or fill in a location.',null,{timeout:3000});
    await page.reload();assert.equal(await pay(),'140000');assert.equal(await page.locator('[name=locations]').inputValue(),'United States');
    assert.equal(await page.locator('[name=remoteOnly]').isChecked(),false,'the last rules that worked are the ones kept');
    assert.match(await page.locator('aside > p').first().textContent(),/^Saved in this browser as you type\./);
  }));
  test('the example and the file import come before the search rules and are on the first screen; what they load is brought into view',async()=>{
    for(const viewport of [PHONE,DESKTOP])await withPage(viewport,async page=>{
      const rules=await page.locator('#rules').boundingBox();
      for(const id of ['#import','#example']){
        const box=await page.locator(id).boundingBox();
        assert.ok(box.y+box.height<=viewport.height,`${id} is on the first screen at ${viewport.width}px`);
        assert.ok(await page.locator(id).evaluate((el,form)=>!!(el.compareDocumentPosition(document.querySelector(form))&Node.DOCUMENT_POSITION_FOLLOWING),'#rules'),`${id} comes before the rules form`);
        assert.ok(box.y<rules.y,`${id} is above the rules form`);
      }
      if(viewport===DESKTOP){const results=await page.locator('section[aria-labelledby=results-heading]').boundingBox();assert.ok(Math.abs(results.y-(await page.locator('.workspace aside').boundingBox()).y)<2&&results.x>rules.x,'the rules stay beside the listings');}
      await page.locator('#example').click();await page.waitForFunction(()=>document.querySelectorAll('#listings .job').length===1);
      assert.ok(await inView(page.locator('#listings .job h3')),`the example listing is brought into view at ${viewport.width}px`);
      assert.ok(await inView(page.locator('#status')),'with the status line that says what was loaded');
      assert.equal(await page.evaluate(()=>document.activeElement.id),'listings');
    })();
  });
  test('the first Tab stop is a skip link to the listings, and the example and the file import are a few Tabs from the top',withPage(DESKTOP,async page=>{
    const skip=page.locator('a.skip');assert.equal(await skip.count(),1,'there is a skip link');
    assert.equal(await inView(skip),false,'hidden until it has focus');
    await page.keyboard.press('Tab');
    assert.deepEqual(await page.evaluate(()=>[document.activeElement.textContent,document.activeElement.getAttribute('href')]),['Skip to listings','#listings']);
    assert.ok(await inView(skip),'shown once it has focus');
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'listings');
    await page.goto(url);await page.waitForFunction(()=>document.querySelector('#count').textContent.includes('rule matches'));
    const tabs={};for(let i=1;i<=8;i++){await page.keyboard.press('Tab');tabs[await page.evaluate(()=>document.activeElement.id)]??=i;}
    assert.ok(tabs.import<=5&&tabs.example<=6,JSON.stringify(tabs));
  }));
  test('before the extension download, the page says it needs a computer with a Chromium browser',withPage(PHONE,async page=>{
    const note=await page.locator('a[download]').evaluate(a=>{const el=document.getElementById(a.getAttribute('aria-describedby'));return el&&{text:el.textContent,before:!!(el.compareDocumentPosition(a)&Node.DOCUMENT_POSITION_FOLLOWING)};});
    assert.ok(note,'the download link is described by a note');
    assert.equal(note.text,'Needs a computer with Chrome or another Chromium browser. It does not work on a phone.');
    assert.ok(note.before,'the note comes before the link');
  }));
  test('an empty list points to the example and to importing a file',withPage(PHONE,async page=>{
    assert.equal(await page.locator('#listings > p').textContent(),'No listings yet. Start with the fictional example or a file of listings at the top of the page, or search employer boards above.');
    await page.locator('#listings a[href="#start"]').click();
    assert.equal(await page.evaluate(()=>document.activeElement.id),'start');
    assert.ok(await inView(page.locator('#import'))&&await inView(page.locator('#example')),'both are on screen after following it');
    await page.locator('#example').click();await page.waitForFunction(()=>document.querySelectorAll('#listings .job').length===1);
    assert.equal(await page.locator('#listings > p').count(),0,'gone once there are listings');
  }));
  test('the place field says that leaving it empty means any place',withPage(PHONE,async page=>{
    const field=page.locator('[name=locations]');
    const hint=await field.evaluate(el=>document.getElementById(el.getAttribute('aria-describedby'))?.textContent);
    assert.equal(hint,'Leave empty for any place, when Remote roles only is ticked.');
    const box=await field.boundingBox(),under=await page.locator('#locations-hint').boundingBox();
    assert.ok(under.y>=box.y+box.height&&under.y-(box.y+box.height)<16,'right under the field');
  }));
  test('downloading the extension says on screen that the download started',withPage(PHONE,async page=>{
    const [download]=await Promise.all([page.waitForEvent('download'),page.locator('a[download]').click()]);
    assert.equal(download.suggestedFilename(),'evolve-jobs-extension.zip');
    await page.waitForFunction(()=>document.querySelector('#download-status')?.textContent,null,{timeout:3000});
    assert.equal(await page.locator('#download-status').textContent(),"Download started. Look for evolve-jobs-extension.zip in your browser's downloads.");
    assert.equal(await page.locator('#download-status').getAttribute('role'),'status');
    assert.ok(await inView(page.locator('#download-status')),'on screen next to the link');
  }));
  test('keyboard focus on the file import is easy to see',withPage(DESKTOP,async page=>{
    for(let i=0;i<10&&await page.evaluate(()=>document.activeElement.id)!=='import';i++)await page.keyboard.press('Tab');
    const look=await page.evaluate(()=>{const input=document.activeElement,box=getComputedStyle(input.closest('label.file')),own=getComputedStyle(input);
      return {id:input.id,ring:box.outlineStyle,width:parseFloat(box.outlineWidth),offset:parseFloat(box.outlineOffset),own:own.outlineColor,fill:box.backgroundColor};});
    assert.equal(look.id,'import');
    assert.deepEqual([look.ring,look.width>=2,look.offset>0],['solid',true,true],'a ring around the whole box, like the buttons have');
    assert.notEqual(look.own,look.fill,'the field\'s own outline is not the colour of the box it sits in');
  }));
  test('scrolling with the mouse wheel over the focused pay field scrolls the page and leaves the pay floor alone',withPage(DESKTOP,async page=>{
    const field=page.locator('[name=minAnnual]');await field.fill('130000');
    const box=await field.boundingBox();await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
    const before=await page.evaluate(()=>scrollY);await page.mouse.wheel(0,300);await page.waitForTimeout(800);
    assert.equal(await field.inputValue(),'130000');
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('evolve-jobs-rules'))?.minAnnual),130000);
    assert.ok(await page.evaluate(()=>scrollY)>before,'the page scrolled');
  }));
  test('a click on the empty-list link or a listing link just after a rule was edited and saved is not lost',withPage(DESKTOP,async page=>{
    const rule=page.locator('[name=excludedTerms]');
    const saved=v=>page.waitForFunction(v=>JSON.parse(localStorage.getItem('evolve-jobs-rules'))?.excludedTerms.join()===v,v,{timeout:5000});
    await rule.fill('clearance, visa');await saved('clearance,visa');
    await page.locator('#listings a[href="#start"]').click();
    assert.equal(await page.evaluate(()=>document.activeElement.id),'start','the empty-list link moved focus');
    await page.context().route('https://jobs.lever.co/**',route=>route.fulfill({contentType:'text/html',body:'listing'}));
    const listing={version:1,id:'lever:bluefin-widgets:fe-101',provider:'lever',board:'bluefin-widgets',postingId:'fe-101',title:'Frontend Engineer',company:'bluefin-widgets',location:'United States',remote:true,description:'javascript',salaryMin:135000,salaryMax:165000,currency:'USD',fetchedAt:Date.now()};
    await page.locator('#import').setInputFiles({name:'jobs.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify([listing]))});
    await page.waitForFunction(()=>document.querySelectorAll('#listings .job').length===1);
    await rule.fill('clearance');await saved('clearance');
    const [popup]=await Promise.all([page.waitForEvent('popup',{timeout:3000}),page.locator('#listings a',{hasText:'Review employer listing'}).click()]);
    assert.match(popup.url(),/jobs\.lever\.co\/bluefin-widgets\/fe-101/);
  }));
  test('the line under Save is announced on leaving a field or pressing Save, once, and not again for each save while typing',withPage(DESKTOP,async page=>{
    const SAVED='Search rules saved in this browser.',field=page.locator('[name=minAnnual]');
    await page.evaluate(()=>{window.said=[];new MutationObserver(()=>window.said.push(document.querySelector('#rules-status').textContent)).observe(document.querySelector('#rules-status'),{childList:true,characterData:true,subtree:true});});
    const said=async()=>{const r=await page.evaluate(()=>window.said);await page.evaluate(()=>{window.said=[];});return r;};
    await field.fill('130000');await page.waitForFunction(t=>document.querySelector('#rules-status').textContent===t,SAVED,{timeout:5000});
    assert.deepEqual(await said(),[SAVED],'the first save while typing shows the words');
    await field.fill('135000');await page.waitForFunction(()=>JSON.parse(localStorage.getItem('evolve-jobs-rules')).minAnnual===135000,null,{timeout:5000});await page.waitForTimeout(300);
    assert.deepEqual(await said(),[],'a later save while typing, with the same words, says nothing');
    await page.locator('#rules button[type=submit]').click();await page.waitForTimeout(400); // leaves the field (change), then submits
    assert.deepEqual((await said()).map(t=>t.trim()),[SAVED],'leaving the field and pressing Save in one click is announced once');
  }));
  test('a pause under a second while typing saves nothing; a pause over a second saves what is typed so far',withPage(DESKTOP,async page=>{
    const stored=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('evolve-jobs-rules'))?.minAnnual??null);
    await page.locator('[name=minAnnual]').fill('13');await page.waitForTimeout(700);
    assert.equal(await stored(),null,'nothing saved 0.7 s after the last key');
    await page.waitForTimeout(700);
    assert.equal(await stored(),13,'saved after a longer pause');
  }));
  test('a rule edit still waiting to be saved is saved when the page is hidden (another tab, or the phone home screen)',withPage(DESKTOP,async page=>{
    await page.locator('[name=minAnnual]').fill('150000');
    const stored=await page.evaluate(()=>{
      Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>'hidden'});document.dispatchEvent(new Event('visibilitychange'));
      return JSON.parse(localStorage.getItem('evolve-jobs-rules'))?.minAnnual??null;
    });
    assert.equal(stored,150000);
  }));
  test('with browser storage blocked the line under Save keeps saying so, on every later save',withPage(DESKTOP,async page=>{
    const SESSION='Rules applied for this session; browser storage is unavailable.',line=()=>page.locator('#rules-status').textContent().then(t=>t.trim());
    await page.addInitScript(()=>{Storage.prototype.setItem=()=>{throw new DOMException('blocked','QuotaExceededError');};});
    await page.reload();await page.waitForFunction(()=>document.querySelector('#count').textContent.includes('rule matches'));
    await page.locator('[name=minAnnual]').fill('140000');
    await page.waitForFunction(t=>document.querySelector('#rules-status').textContent.trim()===t,SESSION,{timeout:5000}); // the pause after typing
    await page.keyboard.press('Tab');await page.waitForTimeout(200);assert.equal(await line(),SESSION,'after leaving the field');
    await page.locator('#rules button[type=submit]').click();await page.waitForTimeout(200);assert.equal(await line(),SESSION,'after Save');
  }));
  test('a click on a listing link straight after typing a rule acts, and the list then redraws with the new rule',withPage(DESKTOP,async page=>{
    await page.context().route('https://jobs.lever.co/**',route=>route.fulfill({contentType:'text/html',body:'listing'}));
    const listing={version:1,id:'lever:bluefin-widgets:fe-101',provider:'lever',board:'bluefin-widgets',postingId:'fe-101',title:'Frontend Engineer',company:'bluefin-widgets',location:'United States',remote:true,description:'javascript',salaryMin:135000,salaryMax:165000,currency:'USD',fetchedAt:Date.now()};
    await page.locator('#import').setInputFiles({name:'jobs.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify([listing]))});
    await page.waitForFunction(()=>document.querySelector('#listings .job')?.textContent.includes('Matches your rules'));
    await page.locator('[name=excludedTerms]').fill('javascript');
    const [popup]=await Promise.all([page.waitForEvent('popup',{timeout:3000}),page.locator('#listings a',{hasText:'Review employer listing'}).click()]);
    assert.match(popup.url(),/jobs\.lever\.co\/bluefin-widgets\/fe-101/);
    await page.waitForFunction(()=>document.querySelector('#listings .job')?.textContent.includes('Excluded terms present'),null,{timeout:3000});
  }));
  test('a half-finished rule edit made while the matcher downloads is applied once it is typed back, and the line is read whole',withPage(DESKTOP,async page=>{
    const pay=page.locator('[name=minAnnual]');await pay.fill('120000');await page.locator('#rules button[type=submit]').click();
    await page.route('**/matcher.wasm',async route=>{await new Promise(r=>setTimeout(r,2000));await route.continue();});
    await page.reload();await pay.fill(''); // while the matcher is still downloading
    await page.waitForFunction(()=>document.querySelector('#count').textContent.includes('rule matches'),null,{timeout:8000});
    await pay.fill('120000');
    await page.waitForFunction(t=>document.querySelector('#rules-status').textContent.trim()===t,'Search rules saved in this browser.',{timeout:5000});
    await page.locator('#example').click();
    await page.waitForFunction(()=>document.querySelectorAll('#listings .job').length===1,null,{timeout:3000});
    assert.equal(await page.locator('#rules-status').getAttribute('aria-atomic'),'true');
  }));
  test('after a right-click on a rule field, a rule typed by keyboard still redraws the list',withPage(DESKTOP,async page=>{
    const listing={version:1,id:'lever:bluefin-widgets:fe-101',provider:'lever',board:'bluefin-widgets',postingId:'fe-101',title:'Frontend Engineer',company:'bluefin-widgets',location:'United States',remote:true,description:'javascript',salaryMin:135000,salaryMax:165000,currency:'USD',fetchedAt:Date.now()};
    await page.locator('#import').setInputFiles({name:'jobs.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify([listing]))});
    await page.waitForFunction(()=>document.querySelector('#listings .job')?.textContent.includes('Matches your rules'));
    const field=page.locator('[name=excludedTerms]');await field.focus();
    await field.evaluate(el=>{ // a right-click: the context menu swallows the pointerup
      el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,composed:true,button:2,buttons:2,isPrimary:true,pointerType:'mouse'}));
      el.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,composed:true,button:2,cancelable:true}));
    });
    await page.keyboard.press('End');await page.keyboard.type(', javascript');
    await page.waitForFunction(t=>document.querySelector('#rules-status').textContent.trim()===t,'Search rules saved in this browser.',{timeout:5000});
    await page.waitForFunction(()=>document.querySelector('#listings .job')?.textContent.includes('Excluded terms present'),null,{timeout:3000});
  }));
});
