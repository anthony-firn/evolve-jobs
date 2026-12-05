import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import path from 'node:path';
test('browser loads WASM under the site CSP, searches direct employer fixtures and stores rules locally',async()=>{
  const root=path.resolve('dist/site');
  const server=createServer(async(req,res)=>{
    try{const rel=new URL(req.url,'http://localhost').pathname;const file=path.join(root,rel==='/'?'index.html':rel);if(!file.startsWith(root+'/'))throw new Error('Path');const body=await readFile(file);res.setHeader('Content-Type',({'.js':'text/javascript','.css':'text/css','.wasm':'application/wasm','.html':'text/html','.webmanifest':'application/manifest+json'})[path.extname(file)]||'application/octet-stream');res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self'; connect-src 'self' https://api.lever.co https://boards-api.greenhouse.io https://api.ashbyhq.com wss:; object-src 'none'; form-action 'none'");res.end(body);}catch{res.writeHead(404).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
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
    await page.evaluate(()=>navigator.serviceWorker.ready);await page.reload();
    await page.context().setOffline(true);await page.reload();
    await page.locator('#example').click();assert.match(await page.locator('#status').textContent(),/Fictional example/);
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});
