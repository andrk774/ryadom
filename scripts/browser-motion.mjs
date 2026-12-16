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
  assert.equal(await page.locator('.toast-history[aria-hidden=true]:not([aria-live])').count(),2);
  assert.equal(await page.locator('.toast-stack [role=status]').count(),1);
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.evaluate(()=>{window.effects=[];});
  await page.click('#theme');
  await page.click('#layout');
  await fav.click();
  await page.waitForFunction(()=>document.querySelector('[data-fav]').getAttribute('aria-pressed')==='false');
  assert.deepEqual(await page.evaluate(()=>window.effects),[]);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);

  const id=await fav.getAttribute('data-fav');
  await page.goto(base+'/#/listing/'+id);
  const save=page.locator('#fav-big');
  await save.click();
  await page.waitForSelector('#fav-big[aria-pressed=true]');
  assert.equal(await page.locator('.action-art').count(),0);
  await save.click();
  await page.waitForSelector('#fav-big[aria-pressed=false]');
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.route('**/api/favorites/'+id,r=>r.fulfill({status:503,json:{error:'Повторите позже'}}),{times:1});
  await save.click();
  await page.getByText('Повторите позже',{exact:true}).waitFor();
  assert.equal(await save.getAttribute('aria-pressed'),'false');
  assert.equal(await page.locator('.save-art').count(),0);
  await save.click();
  await page.locator('.save-art[aria-hidden=true] .cart .category-symbol').waitFor();
  assert.ok(await page.getByRole('button',{name:'♥ В избранном',exact:true}).isVisible());
  await save.click();
  await page.waitForSelector('#fav-big[aria-pressed=false]');
  assert.equal(await page.locator('.save-art').count(),0);

  await page.setViewportSize({width:320,height:780});
  await page.click('#make-qr');
  const qr=page.locator('#listing-qr a');
  const downloadQR=async()=>{
    const [file]=await Promise.all([page.waitForEvent('download'),qr.click()]);
    assert.equal(file.suggestedFilename(),'ryadom-'+id+'.png');
    assert.equal(await file.failure(),null);
  };
  await downloadQR();
  await qr.locator('.parachute').waitFor();
  assert.ok(await qr.evaluate(link=>link.getAnimations({subtree:true}).some(a=>a.animationName==='ry-glide')));
  await downloadQR();
  assert.equal(await qr.locator('.download-art').count(),1);
  await page.emulateMedia({reducedMotion:'reduce'});
  await qr.locator('.download-art').waitFor({state:'detached'});
  await downloadQR();
  assert.equal(await qr.locator('.download-art').count(),0);
  assert.deepEqual(errors,[]);
  console.log('Motion passed: catalog, toasts, favorite success and failure, QR downloads, reduced motion.');
} finally {
  await browser?.close();
  await app.close();
  fs.rmSync(dir,{recursive:true,force:true});
}
