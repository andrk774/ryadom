import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import {createTestApp} from './fixture.mjs';
import {seed} from '../server/seed.js';

const root=path.resolve(os.tmpdir()),dir=fs.mkdtempSync(path.join(root,'ryadom-gallery-'));
const app=await createTestApp({dataDir:dir,abuseProtection:false,sendMail:async()=>{}});
let browser;
try {
  await seed(app.db);
  await app.db.prepare('UPDATE listings SET photos=? WHERE id=1').run(JSON.stringify(['/favicon.svg','/vendor/leaflet/images/marker-icon.png']));
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+app.server.address().port;
  browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_EXECUTABLE||undefined});
  const page=await browser.newPage({viewport:{width:390,height:600},reducedMotion:'reduce'});
  page.setDefaultTimeout(8000);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const register=await page.request.post(url+'/api/auth/register',{data:{name:'Gallery tester',email:'gallery@example.test',password:'password123',city:'Казань'}});
  assert.equal(register.status(),201);
  const saved=await (await page.request.post(url+'/api/searches',{data:{name:'Initial search',filters:{q:'велосипед'}}})).json();
  await page.goto(url+'/#/searches');
  await page.getByRole('link',{name:'Изменить фильтры'}).click();
  await page.getByRole('button',{name:'Сохранить изменения поиска'}).waitFor();
  page.once('dialog',d=>d.accept('Updated search'));
  await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/searches/'+saved.id)&&r.request().method()==='PUT'),page.getByRole('button',{name:'Сохранить изменения поиска'}).click()]);
  const searches=await (await page.request.get(url+'/api/searches')).json();
  assert.equal(searches.items.length,1);assert.equal(searches.items[0].id,saved.id);assert.equal(searches.items[0].name,'Updated search');
  // Hash navigation preserves the old DOM until the new request finishes.
  // Wait for the unfiltered result request and committed view before scrolling.
  await Promise.all([
    page.waitForResponse(r=>new URL(r.url()).pathname==='/api/listings'&&!new URL(r.url()).search),
    page.goto(url+'/#/'),
  ]);
  await page.waitForSelector('#view[aria-busy="false"] .card');
  // A small viewport exercises a real long result list.
  await page.locator('.card-link').last().scrollIntoViewIfNeeded();
  const offset=await page.evaluate(()=>scrollY);assert.ok(offset>100);
  await page.locator('.card-link').last().click();await page.waitForSelector('#make-qr');
  await page.goBack();await page.waitForSelector('.card');
  await page.waitForFunction(y=>Math.abs(scrollY-y)<5,offset);
  await page.goto(url+'/#/listing/1');await page.waitForSelector('#main-photo');
  await page.click('.open-gallery');
  const area=page.locator('.zoom-area');let bounds=await area.boundingBox();
  await page.mouse.move(bounds.x+bounds.width-20,bounds.y+40);await page.mouse.down();
  await page.mouse.move(bounds.x+20,bounds.y+42,{steps:5});await page.mouse.up();
  assert.equal(await page.locator('.lightbox output').textContent(),'2 / 2');
  assert.equal(await page.locator('.zoomed').count(),0);
  await page.click('#zoom');assert.equal(await page.getAttribute('#zoom','aria-pressed'),'true');
  await page.click('#zoom');
  await page.mouse.move(bounds.x+30,bounds.y+30);await page.mouse.down();
  await area.dispatchEvent('pointercancel',{pointerId:1,isPrimary:true});
  await page.mouse.move(bounds.x+130,bounds.y+30);await page.mouse.up();
  assert.equal(await page.locator('.lightbox output').textContent(),'2 / 2');
  await page.goBack();await page.waitForSelector('.lightbox',{state:'detached'});
  assert.ok((await page.getAttribute('#main-photo','src')).includes('marker-icon'));
  assert.ok(await page.locator('.open-gallery').evaluate(e=>e===document.activeElement));
  await page.click('.open-gallery');bounds=await area.boundingBox();
  await page.mouse.move(bounds.x+30,bounds.y+20);await page.mouse.down();
  await page.mouse.move(bounds.x+32,bounds.y+155,{steps:5});await page.mouse.up();
  await page.waitForSelector('.lightbox',{state:'detached'});
  await page.waitForFunction(()=>!history.state?.ryGallery);
  await page.evaluate(()=>{document.querySelector('.open-gallery').click();document.querySelector('.lightbox').close();document.querySelector('.open-gallery').click();});
  await page.waitForTimeout(100);
  await page.waitForSelector('.lightbox[open]');
  await page.locator('.lightbox[open] #close-photo').click();
  await page.waitForSelector('.lightbox',{state:'detached'});
  await page.waitForFunction(()=>!history.state?.ryGallery,{},{timeout:3000});
  await page.click('.open-gallery');
  await page.evaluate(()=>{location.hash='#/';});
  await page.waitForSelector('.card');await page.waitForSelector('.lightbox',{state:'detached'});
  assert.equal(await page.locator('#view').evaluate(e=>e.inert),false,'route abort releases gallery and inert state');
  await page.route('**/api/listings/999999',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Fixture unavailable'})}));
  await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/listings/999999')),page.evaluate(()=>{location.hash='#/listing/999999';})]);
  await page.waitForFunction(()=>document.querySelector('#view').getAttribute('aria-busy')==='false');
  assert.equal(await page.locator('#view').evaluate(e=>e.inert),false,'failed request releases inert state');
  assert.deepEqual(errors,[]);
  console.log('PASS: saved search edit, list scroll restoration, swipe, zoom, pointer cancellation, Back and swipe-close.');
} finally {
  await browser?.close();await app.close();
  assert.equal(path.dirname(path.resolve(dir)),root);assert.ok(path.basename(dir).startsWith('ryadom-gallery-'));
  fs.rmSync(dir,{recursive:true,force:true});
}
