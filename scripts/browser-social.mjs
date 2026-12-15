import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright';
import {createTestApp} from './fixture.mjs';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ryadom-social-'));
const app=await createTestApp({dataDir:dir,sendMail:async()=>{}});
await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+app.server.address().port;
const errors=[];
let browser;
fs.mkdirSync('.qa',{recursive:true});
async function user(name,email,width) {
  const page=await browser.newPage({viewport:{width,height:940},timezoneId:'Europe/Moscow'});
  page.setDefaultTimeout(15000);
  page.on('pageerror',e=>errors.push(e.message));
  const result=await page.request.post(base+'/api/auth/register',{data:{name,email,password:'password123',city:'Казань'}});
  assert.equal(result.status(),201);
  return page;
}
async function create(page,kind,title) {
  await page.goto(base+'/#/new');
  await page.selectOption('#editor [name=kind]',kind);
  await page.fill('#editor [name=title]',title);
  await page.fill('#editor [name=description]','Для прогулок в городском парке');
  await page.selectOption('#editor [name=category]','hobby');
  await page.fill('#editor [name=price]','350');
  await page.click('#editor [type=submit]');
  await page.waitForURL(/#\/listing\/\d+$/);
  return page.url();
}
try {
  browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_EXECUTABLE||undefined});
  const owner=await user('Анна','anna@example.test',1280);
  const tenant=await user('Максим','max@example.test',390);
  const item=await create(owner,'rental','Городской велосипед');
  await tenant.goto(base+'/#/');
  await tenant.click('a[href="#/?format=rental"]');
  await tenant.getByRole('heading',{name:'Аренда',exact:true}).waitFor();
  await tenant.locator('.card-link').click();
  await tenant.waitForSelector('#listing-dates');
  await tenant.click('#contact [type=submit]');
  await tenant.waitForURL(/#\/messages\/\d+$/);
  await owner.goto(tenant.url());
  await owner.locator('#presence').getByText('В сети').waitFor();
  await tenant.fill('#send textarea','Можно на два дня?');
  await owner.locator('#presence').getByText('Печатает…').waitFor();
  await tenant.click('#send button');
  const message=owner.locator('.msg').filter({hasText:'Можно на два дня?'});
  await message.locator('[data-open-reactions]').click();
  await message.locator('[data-emoji="👍"]').click();
  await message.locator('.msg-actions span').getByText('👍').waitFor();
  await message.locator('[data-reply]').click();
  await owner.fill('#send textarea','Да, выберите даты.');
  await owner.click('#send button');
  await tenant.locator('blockquote').getByText(/Можно на два дня/).waitFor();
  await tenant.locator('#log').screenshot({path:'.qa/replies.png'});
  await tenant.click('#meeting summary');
  const day=86400000, start=(Math.floor(Date.now()/day)+3)*day;
  const date=t=>new Date(t).toISOString().slice(0,10);
  await tenant.fill('#meeting [name=place]','У главного входа в парк');
  await tenant.fill('#meeting [name=at]',date(start)+'T10:30');
  await tenant.click('#meeting button');
  await owner.click('#agreements [data-status=accepted]');
  await tenant.getByText('Согласовано',{exact:true}).waitFor();
  await tenant.click('#rental summary');
  await tenant.fill('#rental [name=starts]',date(start));
  await tenant.fill('#rental [name=ends]',date(start+day));
  assert.match(await tenant.innerText('#rental output'),/700/);
  await tenant.click('#rental [type=submit]');
  await owner.click('#agreements [data-status=accepted]');
  await tenant.waitForFunction(()=>document.querySelectorAll('#agreements .notice').length===2 &&
    [...document.querySelectorAll('#agreements p')].every(el=>el.textContent==='Согласовано'));
  for (const page of [owner,tenant]) assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await owner.screenshot({path:'.qa/plans.png'});
  await tenant.goto(item);
  await tenant.waitForSelector('#listing-dates');
  if(new Date(start).getUTCMonth()!==new Date().getUTCMonth()) await tenant.click('#listing-dates [aria-label="Следующий месяц"]');
  await tenant.waitForSelector('#listing-dates [data-day="'+date(start)+'"].busy-day');
  await tenant.locator('#listing-dates').evaluate(el=>el.scrollIntoView({block:'center'}));
  await tenant.locator('#listing-dates').screenshot({path:'.qa/rental.png'});
  const wanted=await create(owner,'wanted','Ищу детский шлем');
  await tenant.goto(base+'/#/');
  await tenant.click('a[href="#/?format=wanted"]');
  await tenant.getByRole('heading',{name:'Ищу товар',exact:true}).waitFor();
  assert.equal(await tenant.locator('.card').count(),1);
  await tenant.click('.card-link');
  await tenant.waitForURL(wanted);
  assert.match(await tenant.inputValue('#contact textarea'),/предложить/);
  await tenant.click('#contact [type=submit]');
  await tenant.waitForSelector('#send');
  assert.equal(await tenant.locator('#offer-form').count(),0);
  assert.deepEqual(errors,[]);
  console.log('Social checks passed: presence, typing, quotes, reactions, meeting, rental, calendar, wanted.');
} catch(e) {
  console.error(errors);
  for(const [i,ctx] of browser?.contexts().entries()||[]) await ctx.pages()[0]?.screenshot({path:'.qa/social-error-'+i+'.png'}).catch(()=>{});
  throw e;
} finally {
  await browser?.close();
  await app.close();
  fs.rmSync(dir,{recursive:true,force:true});
}
