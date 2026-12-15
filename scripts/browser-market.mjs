import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright';
import {createTestApp} from './fixture.mjs';

const root=path.resolve(os.tmpdir()),dir=fs.mkdtempSync(path.join(root,'ryadom-market-browser-'));
const app=await createTestApp({dataDir:dir,moderationRequired:true,abuseProtection:false,sendMail:async()=>{}});
await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
const base=`http://127.0.0.1:${app.server.address().port}`;
let browser;const errors=[];
try {
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_EXECUTABLE||undefined});
  async function account(name,mobile=false) {
    const context=await browser.newContext({viewport:mobile?{width:390,height:844}:{width:1440,height:1000}});
    const response=await context.request.post(base+'/api/auth/register',{data:{name,email:name+'@example.test',password:'password123',city:'Казань'}});
    assert.equal(response.status(),201);const id=(await response.json()).user.id;
    const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
    page.on('dialog',d=>d.accept('Проверено: описание соответствует товару'));
    return {context,page,id};
  }
  const seller=await account('seller'),buyer=await account('buyer',true),admin=await account('admin');
  await app.db.prepare("UPDATE users SET role='admin' WHERE id=?").run(admin.id);
  async function request(account,method,url,data) {const response=await account.context.request.fetch(base+url,{method,data});assert.ok(response.ok(),`${method} ${url}: ${response.status()} ${await response.text()}`);return response.json();}
  const product={title:'Велосипед городской',description:'Подробное описание городского велосипеда',price:1000,category:'hobby',city:'Казань',condition:'used',latitude:55.7963,longitude:49.1088};
  await buyer.page.goto(base+`/#/user/${seller.id}`);
  await buyer.page.locator('#follow-seller').click();await buyer.page.getByRole('button',{name:'Отписаться от продавца',exact:true}).waitFor();
  const listing=(await request(seller,'POST','/api/listings',product)).listing;
  await admin.page.goto(base+'/#/admin');
  await admin.page.locator(`.moderation-select[value="${listing.id}"]`).check();
  await admin.page.locator('[data-batch=approved]').click();
  await admin.page.waitForFunction(()=>!document.querySelector('.moderation-select'));
  await buyer.page.goto(base+'/#/notifications');await buyer.page.getByText(/Новое объявление продавца/).waitFor();
  await buyer.page.goto(base+`/#/listing/${listing.id}`);await buyer.page.locator('#fav-big').click();await buyer.page.getByRole('button',{name:'♥ В избранном',exact:true}).waitFor();
  await request(seller,'PATCH',`/api/listings/${listing.id}`,{price:700});
  await admin.page.reload();await admin.page.locator(`.moderation-select[value="${listing.id}"]`).check();await admin.page.locator('[data-batch=approved]').click();await admin.page.waitForFunction(()=>!document.querySelector('.moderation-select'));
  await buyer.page.goto(base+'/#/notifications');await buyer.page.getByText(/цена снизилась с 1000 до 700/).waitFor();
  await buyer.page.locator('#search [name=q]').fill('велосепед');
  await buyer.page.waitForFunction(()=>[...document.querySelectorAll('#search-suggestions option')].some(o=>o.value==='велосипед'));
  await buyer.page.locator('#search button').click();await buyer.page.getByText(/Показаны результаты для/).waitFor();
  await buyer.page.goto(base+'/#/');
  // Network-independent rendering test. Production uses normal OSM tiles and browser caching.
  await buyer.page.route('https://tile.openstreetmap.org/**',route=>route.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9C8AAAAASUVORK5CYII=','base64')}));
  await buyer.page.getByRole('link',{name:'На карте',exact:true}).click();await buyer.page.locator('.leaflet-interactive').waitFor();
  assert.equal(await buyer.page.locator('.map-results a').count(),1);
  await buyer.page.click('#draw-route');
  await buyer.page.locator('#market-map').click({position:{x:80,y:90}});
  await buyer.page.locator('#market-map').click({position:{x:90,y:110}});
  await buyer.page.waitForFunction(()=>document.querySelector('#route-status').textContent.includes('Вдоль линии'));
  await buyer.page.click('#reset-route');
  assert.equal(await buyer.page.locator('.map-results a:visible').count(),1);
  await buyer.page.getByText(/Координаты округлены/).waitFor();
  assert.equal(await buyer.page.locator('.leaflet-control-attribution a').filter({hasText:'OpenStreetMap'}).count(),1);
  fs.mkdirSync('.qa',{recursive:true});await buyer.page.screenshot({path:'.qa/market-map-mobile.png',fullPage:true});
  assert.ok(await buyer.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await buyer.page.goto(base+`/#/listing/${listing.id}`);await buyer.page.locator('#contact button').click();await buyer.page.waitForURL(/#\/messages\/\d+/);
  const conversationId=Number(buyer.page.url().split('/').at(-1));
  await buyer.page.locator('#offer-form [name=amount]').fill('650');await buyer.page.locator('#offer-form button').click();await buyer.page.getByText('650 ₽ · Ожидает решения',{exact:true}).waitFor();
  await seller.page.goto(base+`/#/messages/${conversationId}`);await seller.page.locator('[data-decision=accepted]').click();await seller.page.getByRole('button',{name:'Подтвердить завершение сделки',exact:true}).waitFor();
  await seller.page.locator('[data-deal=confirm]').click();
  await buyer.page.reload();await buyer.page.locator('[data-deal=confirm]').click();await buyer.page.getByText(/Сделка завершена\./).waitFor();
  await buyer.page.screenshot({path:'.qa/market-trade-mobile.png',fullPage:true});
  assert.ok(await buyer.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await buyer.page.goto(base+`/#/user/${seller.id}`);await buyer.page.locator('#review [name=text]').fill('Хорошая сделка');await buyer.page.locator('#review button[type=submit]').click();await buyer.page.getByText('Подтверждённая сделка',{exact:true}).waitFor();
  await seller.page.goto(base+`/#/user/${seller.id}`);await seller.page.locator('[data-review-reply]').click();await seller.page.getByText(/Ответ продавца: Проверено/).waitFor();
  await buyer.page.reload();await buyer.page.locator('[data-review-report]').click();await buyer.page.getByText('Жалоба отправлена',{exact:true}).waitFor();
  await admin.page.reload();await admin.page.locator('[data-hide-review]').click();
  await admin.page.waitForFunction(()=>Array.from(document.querySelectorAll('main details')).some(el=>el.textContent.includes('Отзыв скрыт')));
  const second=(await request(seller,'POST','/api/listings',{...product,title:'Второй велосипед'})).listing;
  await admin.page.reload();await admin.page.locator(`.moderation-select[value="${second.id}"]`).check();await admin.page.locator('#batch-note').fill('Нужно более подробное описание');await admin.page.locator('[data-batch=rejected]').click();await admin.page.waitForFunction(()=>!document.querySelector('.moderation-select'));
  await seller.page.goto(base+`/#/listing/${second.id}`);await seller.page.locator('#appeal-listing').click();await seller.page.getByText('Обжалование отправлено',{exact:true}).waitFor();
  await admin.page.reload();await admin.page.locator('[data-appeal][data-status=accepted]').click();await admin.page.getByText('Открытых обжалований нет.',{exact:true}).waitFor();
  await seller.page.goto(base+'/#/appeals');await seller.page.getByText('Удовлетворено',{exact:true}).waitFor();
  await admin.page.screenshot({path:'.qa/market-admin.png',fullPage:true});
  assert.deepEqual(errors,[]);
  console.log('Marketplace browser checks passed: follows, price notifications, offers, reservations, confirmed reviews, map, typo search, batch moderation and appeals; desktop and mobile.');
} catch(error) {
  fs.mkdirSync('.qa',{recursive:true});let i=0;
  if(browser)for(const context of browser.contexts())for(const page of context.pages())await page.screenshot({path:`.qa/market-failure-${i++}.png`,fullPage:true}).catch(()=>{});
  console.error('Browser errors:',errors);throw error;
} finally {
  await browser?.close();await app.close();assert.equal(path.dirname(path.resolve(dir)),root);assert.ok(path.basename(dir).startsWith('ryadom-market-browser-'));fs.rmSync(dir,{recursive:true,force:true});
}
