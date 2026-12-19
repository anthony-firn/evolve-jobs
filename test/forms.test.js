import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {fillLever} from '../src/worker.js';
import {visibleToUser} from '../src/visible.js';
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
    await page.setContent(basic+'<div data-sitekey="test"></div>');
    await assert.rejects(()=>fillLever(page,profile),/CAPTCHA/);
  }finally{await browser.close();}
});
test('saved answers are never filled into fields a person cannot see',async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage();
    const traps='<input name="email" id="a" style="position:absolute;left:-9999px"><input name="name" id="b" style="position:fixed;top:-500px"><input name="org" id="c" aria-hidden="true"><input name="phone" id="d" style="opacity:0"><input name="name" id="e" style="width:0;height:0;padding:0;border:0"><div hidden><input name="name" id="f"></div><div style="visibility:hidden"><input name="name" id="g"></div><div inert><input name="name" id="h"></div><input name="email" id="i" type="hidden">';
    await page.setContent(basic+traps);
    await fillLever(page,{...profile,phone:'555',currentCompany:'Co'});
    assert.equal(await page.locator('[name=email]').first().inputValue(),profile.email);
    assert.deepEqual(await page.evaluate(()=>[...'abcdefghi'].map(id=>document.getElementById(id).value)),Array(9).fill(''));
    await page.setContent('<input id="v" name="name"><input id="w" name="name" style="margin-left:50px">');
    assert.deepEqual(await page.locator('input').evaluateAll(els=>els.length),2);
    assert.equal(await page.locator('#v').evaluate(visibleToUser),true);
    assert.equal(await page.locator('#w').evaluate(visibleToUser),true);
  }finally{await browser.close();}
});
