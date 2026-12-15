import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import {createTestApp} from './fixture.mjs';
import { seed } from '../server/seed.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ryadom-browse-'));
const app = await createTestApp({dataDir:dir, sendMail:async()=>{}});
let browser;
try {
  await seed(app.db);
  await app.db.prepare('UPDATE listings SET price=0,photos=? WHERE id=1')
    .run(JSON.stringify(['/favicon.svg','/vendor/leaflet/images/marker-icon.png']));
  await new Promise(resolve => app.server.listen(0, '127.0.0.1',resolve));
  const url = 'http://127.0.0.1:' + app.server.address().port;
  browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_EXECUTABLE || undefined});
  const page = await browser.newPage({viewport:{width:1366,height:900},colorScheme:'light'});
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror',e => errors.push(e.message));
  await page.goto(url);
  await page.waitForSelector('#layout');
  fs.mkdirSync('.qa',{recursive:true});
  await page.screenshot({path:'.qa/browse.png'});
  await page.locator('.shelf summary').first().click();
  await page.setInputFiles('#find-photo','public/vendor/leaflet/images/marker-icon.png');
  await page.waitForSelector('#matches button');
  await page.click('#matches button');
  await page.locator('.shelf summary').first().click();
  await page.click('#next-tip');
  assert.match(await page.innerText('#tips'),/карту/);
  await page.click('#dismiss');
  await page.click('#theme');
  await page.click('#layout');
  await page.click('#customize');
  await page.uncheck('#show-cats');
  await page.reload();
  await page.waitForSelector('.card');
  assert.equal(await page.isVisible('.cats'),false);
  assert.equal(await page.isVisible('#tips'),false);
  assert.equal(await page.getAttribute('html','data-theme'),'dark');
  assert.equal(await page.getAttribute('html','data-layout'),'list');
  await page.locator('[data-step="1"]').first().click();
  assert.match(await page.getAttribute('.card-media img','src'),/marker-icon/);
  await page.locator('[data-compare]').first().click();
  await page.locator('.card-link').first().click();
  await page.click('#make-qr');
  await page.waitForFunction(()=>document.querySelector('#listing-qr img')?.naturalWidth > 200);
  await page.click('.open-gallery');
  await page.keyboard.press('ArrowRight');
  assert.match(await page.getAttribute('.lightbox img','src'),/marker-icon/);
  await page.click('#zoom');
  assert.ok(await page.isVisible('.zoomed'));
  await page.keyboard.press('Escape');
  await page.waitForSelector('.lightbox',{state:'detached'});
  await page.goto(url+'/#/history');
  await page.waitForSelector('.card');
  assert.equal(await page.locator('.card').count(),1);
  await page.goto(url+'/#/compare');
  await page.waitForSelector('.scroll-table');
  assert.match(await page.innerText('table'),/Даром/);
  await page.click('#clear-compare');
  await page.click('a[href="#/?max=0"]');
  await page.waitForFunction(()=>document.querySelector('h1')?.textContent === 'Отдам бесплатно');
  for (const price of await page.locator('.card-price').allTextContents()) assert.equal(price,'Даром');
  await page.goto(url+'/#/');
  await page.waitForFunction(()=>document.querySelector('h1')?.textContent === 'Свежие объявления');
  await page.click('#customize');
  await page.check('#show-cats');
  await page.click('#customize');
  await page.click('#layout');
  await page.reload();
  await page.waitForSelector('.card');
  for (const width of [320,390,768,1280]) {
    await page.setViewportSize({width,height:840});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1),'overflow '+width);
    assert.equal(await page.isVisible('.dock'),width<=680);
    if (width===390) await page.screenshot({path:'.qa/browse-mobile.png'});
  }
  await page.goto(url+'/#/picks');
  await page.getByRole('heading',{name:'Для вас'}).waitFor();
  await page.waitForSelector('.card');
  await page.goto(url+'/#/popular');
  await page.selectOption('#choose-city',{label:'Казань'});
  await page.waitForFunction(()=>[...document.querySelectorAll('.card-meta')].some(c=>c.textContent.includes('Казань')));
  await page.goto(url+'/#/');
  await page.waitForSelector('#layout');
  // Exercise the browser speech API boundary without recording a user's microphone.
  await page.evaluate(()=>{window.SpeechRecognition = class {
    start(){ this.onresult({results:[[{transcript:'велосипед'}]]}); this.onend(); }
    abort(){}
  };});
  await page.locator('.shelf summary').first().click();
  await page.click('#voice');
  await page.waitForFunction(()=>document.querySelector('h1')?.textContent.includes('велосипед'));
  await page.locator('.shelf summary').last().click();
  assert.match(await page.innerText('#recent'),/велосипед/);
  await page.click('#clear-history');
  assert.equal(await page.innerText('#recent'),'');
  await page.waitForFunction(()=>navigator.serviceWorker.controller !== null);
  const manifest = await page.evaluate(async()=> (await fetch('/app.webmanifest')).json());
  assert.equal(manifest.display,'standalone');
  await page.context().setOffline(true);
  await page.reload();
  await page.getByText('Нет соединения').waitFor();
  await page.context().setOffline(false);
  assert.deepEqual(errors,[]);
  console.log('Browse passed: layout, themes, filters, history, comparison, slideshow and zoom.');
} finally {
  await browser?.close();
  await app.close();
  fs.rmSync(dir,{recursive:true,force:true});
}
