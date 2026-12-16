import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright';
import {createTestApp} from './fixture.mjs';
import {seed} from '../server/seed.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ryadom-motion-'));
const app = await createTestApp({dataDir:dir, abuseProtection:false, sendMail:async()=>{}});
let browser;
try {
  await seed(app.db);
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+app.server.address().port;
  browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_EXECUTABLE || undefined});
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(12000);
  const response=await page.request.post(base+'/api/auth/register',{data:{
    name:'Покупатель',email:'movement@example.test',password:'password123',city:'Казань'
  }});
  assert.equal(response.status(),201);
  await page.addInitScript(()=>{
    const animate=Element.prototype.animate;
    window.effects=[];
    Element.prototype.animate=function(...args) {
      window.effects.push(this.id||this.className);
      return animate.apply(this,args);
    };
  });
  await page.goto(base);
  const fav=page.locator('[data-fav]').first();
  await fav.waitFor();
  await fav.click();
  await page.waitForFunction(()=>document.querySelector('[data-fav]').getAttribute('aria-pressed')==='true');
  assert.ok(await page.evaluate(()=>window.effects.some(name=>name.includes('fav on'))));
  await page.click('#layout');
  assert.equal(await page.getAttribute('html','data-layout'),'list');
  await page.evaluate(async()=>{
    const {notify}=await import('/motion.js');
    for(const message of ['Первое','Второе','Третье','Последнее']) notify(document.querySelector('#toast'),message);
  });
  assert.equal(await page.locator('.toast-stack .toast').count(),3);
  assert.equal(await page.locator('#toast').textContent(),'Последнее');
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.evaluate(()=>{window.effects=[];});
  await page.click('#theme');
  await page.click('#layout');
  await fav.click();
  await page.waitForFunction(()=>document.querySelector('[data-fav]').getAttribute('aria-pressed')==='false');
  assert.deepEqual(await page.evaluate(()=>window.effects),[]);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  assert.deepEqual(errors,[]);
  console.log('Motion passed: catalog, saved state, notification limit, reduced motion.');
} finally {
  await browser?.close();
  await app.close();
  fs.rmSync(dir,{recursive:true,force:true});
}
