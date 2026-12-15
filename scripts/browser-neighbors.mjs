import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright';
import {createTestApp} from './fixture.mjs';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ryadom-neighbors-'));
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
import {execFileSync} from 'node:child_process';
try {
  const file=path.join(dir,'demo.webm');
  execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i','color=c=green:s=160x120:d=1','-c:v','libvpx',file]);
  browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_EXECUTABLE||undefined,
    args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
  const owner=await user('Анна','anna@example.test',1280);
  const neighbor=await user('Максим','max@example.test',390);
  await owner.goto(base+'/#/new');
  await owner.selectOption('#editor [name=kind]','task');
  await owner.check('[name=urgent]');
  await owner.fill('#editor [name=store]','Мастерская');
  await owner.fill('#editor [name=title]','Помочь с доставкой велосипеда');
  await owner.fill('#editor [name=description]','Помогите забрать велосипед из мастерской в субботу');
  await owner.selectOption('#editor [name=category]','hobby');
  await owner.fill('#editor [name=price]','350');
  await owner.setInputFiles('#listing-video',file);
  await owner.waitForSelector('#video-preview video');
  await owner.click('#editor [type=submit]');
  await owner.waitForURL(/#\/listing\/\d+$/);
  await owner.waitForFunction(()=>document.querySelector('video')?.readyState>0);
  await owner.getByRole('link',{name:'Мастерская',exact:true}).click();
  await owner.getByRole('heading',{name:'Мастерская (1)'}).waitFor();
  await neighbor.goto(base+'/#/');
  await neighbor.click('a[href="#/?format=neighbors"]');
  await neighbor.locator('.card .tag').getByText('Срочно',{exact:true}).waitFor();
  await neighbor.click('a[href="#/?format=task"]');
  await neighbor.waitForSelector('.card-link');
  await neighbor.screenshot({path:'.qa/neighbors.png',fullPage:true});
  await neighbor.click('.card-link');
  await neighbor.fill('#contact textarea','Hello');
  await neighbor.click('#contact [type=submit]');
  await neighbor.waitForSelector('#send');
  await owner.addInitScript(()=>Object.defineProperty(window,'Translator',{value:{create:async()=>({translate:async()=> 'Привет',destroy(){}})}}));
  await owner.goto(neighbor.url());
  await owner.reload();
  await owner.getByText('Переводить с английского на русский').click();
  await owner.locator('.translated').getByText(/Привет/).waitFor();
  for(const [kind,tag] of [['audio','audio'],['video','video']]) {
    await neighbor.click('#record [data-type='+kind+']');
    await neighbor.getByText('Остановить',{exact:true}).waitFor();
    await neighbor.waitForTimeout(1100);
    await neighbor.getByText('Остановить',{exact:true}).click();
    await neighbor.waitForSelector('#attachments '+tag);
    await neighbor.click('#send button');
    await owner.waitForFunction(t=>document.querySelector('#log '+t)?.readyState>0,tag);
    const src=await owner.getAttribute('#log '+tag,'src');
    assert.equal((await fetch(base+src)).status,404);
    await owner.locator('#log '+tag).evaluate(el=>el.play());
  }
  await owner.locator('#log').screenshot({path:'.qa/chat-media.png'});
  for(const page of [owner,neighbor]) assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  assert.deepEqual(errors,[]);
  console.log('Neighbors passed: task, urgency, video listing, recorded voice and video, playback, translation UI.');
} catch(e) {
  console.error(errors);
  for(const [i,ctx] of browser?.contexts().entries()||[]) await ctx.pages()[0]?.screenshot({path:'.qa/neighbor-error-'+i+'.png'}).catch(()=>{});
  throw e;
} finally {
  await browser?.close();
  await app.close();
  fs.rmSync(dir,{recursive:true,force:true});
}
