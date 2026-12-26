import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {fillLever} from '../src/worker.js';
import {visibleToUser} from '../src/visible.js';
import {trapHTML} from './traps.js';
const basic='<label>Name<input name="name" required></label><label>Email<input name="email" type="email" required></label><label>Resume<input name="resume" type="file" required></label>';
const profile={name:'Test Person',email:'test@example.com',resume:new URL('../LICENSE',import.meta.url).pathname};
test('standard form fills truthful local fields; unknown questions and consent stop automation',async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage();
    await page.setContent(basic);
    await fillLever(page,profile);
    assert.equal(await page.locator('[name=email]').inputValue(),profile.email);
    await page.setContent(basic+'<label>Work authorization<input name="authorization" required></label>');
    await assert.rejects(()=>fillLever(page,profile),/Unanswered field/);
    await fillLever(page,{...profile,answers:{'Work authorization':'Test answer'}});
    await page.setContent(basic+'<label><input type="checkbox" required>Consent</label>');
    await assert.rejects(()=>fillLever(page,profile),/Consent/);
    // A custom-styled choice control (real input invisible under a styled label) still stops the attempt.
    for(const control of ['<label>Yes<input type="radio" name="auth" style="opacity:0;position:absolute"></label>','<label>Agree<input type="checkbox" style="position:absolute;left:-9999px"></label>','<label>Auth<span class="x"><input type="radio" name="auth" style="width:0;height:0;padding:0;margin:0;border:0"></span></label>','<select name="country" style="display:none"><option>US</option></select>']){
      await page.setContent(basic+control);
      await assert.rejects(()=>fillLever(page,profile),/Consent|choice/);
    }
    await page.setContent(basic+'<div data-sitekey="test"></div>');
    await assert.rejects(()=>fillLever(page,profile),/CAPTCHA/);
  }finally{await browser.close();}
});
test('saved answers are never filled into fields a person cannot see',async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage();
    await page.setContent(basic+trapHTML);
    await fillLever(page,{...profile,phone:'555',currentCompany:'Co'});
    assert.equal(await page.locator('[name=email]').first().inputValue(),profile.email);
    assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll('[data-trap]')].filter(e=>e.value!=='').map(e=>e.dataset.trap)),[],'no hidden field was filled');
    await page.setContent('<input id="v" name="name"><input id="w" name="name" style="margin-left:50px">');
    assert.deepEqual(await page.locator('input').evaluateAll(els=>els.length),2);
    assert.equal(await page.locator('#v').evaluate(visibleToUser),true);
    assert.equal(await page.locator('#w').evaluate(visibleToUser),true);
  }finally{await browser.close();}
});
test('a field labelled constructor, toString or __proto__ stops the attempt instead of getting an inherited value',async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage();
    for(const label of ['constructor','toString','__proto__']){
      await page.setContent(basic+`<label>${label}<input name="question" required></label>`);
      for(const answers of [undefined,{},{'Work authorization':'Test answer'}])await assert.rejects(()=>fillLever(page,{...profile,answers}),new RegExp(`Unanswered field: ${label}$`));
      assert.equal(await page.locator('[name=question]').inputValue(),'');
      // A saved answer for exactly that label is still used.
      await fillLever(page,{...profile,answers:JSON.parse(`{"${label}":"Own answer"}`)});
      assert.equal(await page.locator('[name=question]').inputValue(),'Own answer');
    }
  }finally{await browser.close();}
});
