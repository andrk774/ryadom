import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createTestApp} from '../scripts/fixture.mjs';
import {openDb} from '../server/db.js';

async function fixture(t,over={}) {
  const root=path.resolve(os.tmpdir()),dir=fs.mkdtempSync(path.join(root,'ryadom-market-'));
  const app=await createTestApp({dataDir:dir,abuseProtection:false,sendMail:async()=>{},...over});
  await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
  const base=`http://127.0.0.1:${app.server.address().port}`;
  t.after(async()=>{await app.close();assert.equal(path.dirname(path.resolve(dir)),root);assert.ok(path.basename(dir).startsWith('ryadom-market-'));fs.rmSync(dir,{recursive:true,force:true});});
  class Client {
    cookie='';
    async call(method,url,body) {const r=await fetch(base+url,{method,headers:{Cookie:this.cookie,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});if(r.headers.get('set-cookie'))this.cookie=r.headers.get('set-cookie').split(';')[0];return {status:r.status,data:await r.json()};}
    get(url){return this.call('GET',url);}
    post(url,body={}){return this.call('POST',url,body);}
    patch(url,body){return this.call('PATCH',url,body);}
  }
  const register=async name=>{const c=new Client(),r=await c.post('/api/auth/register',{name,email:name+'@example.test',password:'password123',city:'Казань'});assert.equal(r.status,201);c.id=r.data.user.id;return c;};
  return {app,dir,base,register,anon:new Client(),q:sql=>app.db.prepare(sql)};
}
const listing=(extra={})=>({title:'Велосипед городской',description:'Полное описание товара',price:1000,category:'hobby',city:'Казань',condition:'used',...extra});
const chat=async(b,id)=>(await b.post(`/api/listings/${id}/messages`,{text:'Хочу купить'})).data.conversationId;

test('follows and price drops notify only after approval and deduplicate',async t=>{
  const f=await fixture(t,{moderationRequired:true}),s=await f.register('seller'),b=await f.register('buyer'),a=await f.register('admin');
  await f.q("UPDATE users SET role='admin' WHERE id=?").run(a.id);
  assert.equal((await b.call('PUT',`/api/follows/${s.id}`)).status,200);
  assert.equal((await s.call('PUT',`/api/follows/${s.id}`)).status,400);
  const id=(await s.post('/api/listings',listing())).data.listing.id;
  assert.equal((await b.get('/api/notifications')).data.items.length,0);
  await a.patch(`/api/admin/listings/${id}`,{moderation:'approved'});
  assert.equal((await b.get('/api/notifications')).data.items.length,1);
  await b.call('PUT',`/api/favorites/${id}`);
  await s.patch(`/api/listings/${id}`,{price:700});
  assert.deepEqual((await s.get(`/api/listings/${id}`)).data.prices.map(p=>p.price),[1000]);
  assert.equal((await b.get('/api/notifications')).data.items.length,1);
  await a.patch(`/api/admin/listings/${id}`,{moderation:'approved'});
  await a.patch(`/api/admin/listings/${id}`,{moderation:'approved'});
  assert.equal((await b.get('/api/notifications')).data.items.length,2);
  assert.match((await b.get('/api/notifications')).data.items[0].text,/1000.*700/);
  assert.deepEqual((await b.get(`/api/listings/${id}`)).data.prices.map(p=>p.price),[700,1000]);
  await b.call('DELETE',`/api/follows/${s.id}`);
  const next=(await s.post('/api/listings',listing())).data.listing.id;
  await a.patch(`/api/admin/listings/${next}`,{moderation:'approved'});
  assert.equal((await b.get('/api/notifications')).data.items.length,2);
});

test('offers enforce participants, atomic acceptance and one reservation per listing',async t=>{
  const f=await fixture(t),s=await f.register('seller'),b=await f.register('buyer'),other=await f.register('other');
  const id=(await s.post('/api/listings',listing())).data.listing.id,c=await chat(b,id),c2=await chat(other,id);
  assert.equal((await s.post(`/api/conversations/${c}/offers`,{amount:100})).status,403);
  assert.equal((await other.get(`/api/conversations/${c}/trade`)).status,404);
  assert.equal((await b.post(`/api/conversations/${c}/offers`,{amount:-1})).status,400);
  const offer=(await b.post(`/api/conversations/${c}/offers`,{amount:800})).data.id;
  const offer2=(await other.post(`/api/conversations/${c2}/offers`,{amount:900})).data.id;
  assert.equal((await b.patch(`/api/offers/${offer}`,{status:'accepted'})).status,403);
  const responses=await Promise.all([s.patch(`/api/offers/${offer}`,{status:'accepted'}),s.patch(`/api/offers/${offer2}`,{status:'accepted'})]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  assert.equal((await f.q("SELECT COUNT(*) n FROM deals WHERE status='reserved'").get()).n,1);
  assert.equal((await b.get(`/api/listings/${id}`)).data.listing.status,'reserved');
  assert.equal((await s.patch(`/api/listings/${id}`,{status:'sold'})).status,409);
  assert.equal((await s.call('DELETE',`/api/listings/${id}`)).status,409);
  assert.equal((await b.get('/api/listings')).data.items.length,0);
});

test('two confirmations gate reviews, seller replies, reports and hiding affect ratings',async t=>{
  const f=await fixture(t),s=await f.register('seller'),b=await f.register('buyer'),a=await f.register('admin');await f.q("UPDATE users SET role='admin' WHERE id=?").run(a.id);
  const id=(await s.post('/api/listings',listing())).data.listing.id,c=await chat(b,id);
  const d=(await s.post(`/api/conversations/${c}/reserve`)).data.deal;
  // The publication deadline must not prevent completion of an existing reservation.
  await f.q('UPDATE listings SET expires_at=? WHERE id=?').run(Date.now()-1000,id);
  assert.equal((await a.patch(`/api/deals/${d.id}`,{action:'confirm'})).status,404);
  await s.patch(`/api/deals/${d.id}`,{action:'confirm'});
  assert.equal((await b.post(`/api/users/${s.id}/reviews`,{rating:5})).status,403);
  await b.patch(`/api/deals/${d.id}`,{action:'confirm'});
  assert.equal((await b.get(`/api/listings/${id}`)).data.listing.status,'sold');
  assert.equal((await b.post(`/api/users/${s.id}/reviews`,{rating:5,text:'Отлично',dealId:d.id})).status,201);
  const stats=(await s.get('/api/me/stats')).data;
  assert.equal(stats.items.find(l=>l.id===id).soldAt,(await f.q("SELECT updated_at FROM deals WHERE id=?").get(d.id)).updated_at);
  const review=(await b.get(`/api/users/${s.id}`)).data.reviews[0];assert.equal(review.dealId,d.id);
  assert.equal((await b.post(`/api/reviews/${review.id}/reply`,{text:'Подмена'})).status,403);
  await s.post(`/api/reviews/${review.id}/reply`,{text:'Спасибо'});
  await b.post(`/api/reviews/${review.id}/report`,{reason:'Проверка жалобы'});
  assert.equal((await a.get('/api/admin')).data.reports[0].review_id,review.id);
  assert.equal((await b.patch(`/api/admin/reviews/${review.id}`,{hidden:true,note:'Проверка'})).status,403);
  await a.patch(`/api/admin/reviews/${review.id}`,{hidden:true,note:'Нарушение правил'});
  const profile=(await b.get(`/api/users/${s.id}`)).data;assert.equal(profile.reviews.length,0);assert.equal(profile.user.rating,null);
  assert.ok((await b.get(`/api/conversations/${c}`)).data.messages.length);
});

test('cancellation remains possible after blocking and frees listing without losing history',async t=>{
  const f=await fixture(t),s=await f.register('seller'),b=await f.register('buyer');
  const id=(await s.post('/api/listings',listing())).data.listing.id,c=await chat(b,id),d=(await s.post(`/api/conversations/${c}/reserve`)).data.deal;
  await b.call('PUT',`/api/blocks/${s.id}`);
  assert.equal((await s.patch(`/api/deals/${d.id}`,{action:'confirm'})).status,403);
  assert.equal((await b.patch(`/api/deals/${d.id}`,{action:'cancel'})).status,200);
  assert.equal((await b.get(`/api/listings/${id}`)).data.listing.status,'active');
  assert.ok((await b.get(`/api/conversations/${c}`)).data.messages.length);
});

test('suggestions and typo fallback respect city, moderation, blocking and exact search',async t=>{
  const f=await fixture(t),s=await f.register('seller');
  await s.post('/api/listings',listing());
  const query='q='+encodeURIComponent('велосепед');
  const suggested=(await f.anon.get('/api/search/suggestions?'+query)).data;
  assert.equal(suggested.correction,'велосипед');assert.equal(suggested.items.length,1);
  assert.equal((await f.anon.get('/api/listings?'+query)).data.items.length,1);
  assert.equal((await f.anon.get('/api/listings?'+query+'&exact=1')).data.items.length,0);
  assert.equal((await f.anon.get('/api/search/suggestions?'+query+'&city='+encodeURIComponent('Омск'))).data.items.length,0);
  await f.q("UPDATE listings SET moderation='pending'").run();
  assert.equal((await f.anon.get('/api/search/suggestions?'+query)).data.correction,null);
  await f.q("UPDATE listings SET moderation='approved'").run();await f.q('UPDATE users SET blocked=1 WHERE id=?').run(s.id);
  assert.equal((await f.anon.get('/api/listings?'+query)).data.items.length,0);
});

test('map uses public filters and exposes rounded coordinates only',async t=>{
  const f=await fixture(t),s=await f.register('seller');
  const id=(await s.post('/api/listings',listing({latitude:55.7963,longitude:49.1088,district:'Центр'}))).data.listing.id;
  await s.post('/api/listings',listing());
  const map=(await f.anon.get('/api/map')).data;assert.equal(map.total,1);assert.equal(map.items[0].latitude,55.8);assert.equal(map.items[0].longitude,49.11);
  assert.equal((await f.anon.get('/api/map?min=2000')).data.total,0);
  await s.patch(`/api/listings/${id}`,{status:'sold'});
  assert.equal((await f.anon.get('/api/map')).data.items.length,0);
});

test('batch moderation is atomic, requires reasons, and appeals are owner-only and audited',async t=>{
  const f=await fixture(t,{moderationRequired:true}),s=await f.register('seller'),b=await f.register('buyer'),a=await f.register('admin');await f.q("UPDATE users SET role='admin' WHERE id=?").run(a.id);
  const id=(await s.post('/api/listings',listing())).data.listing.id;
  assert.equal((await a.post('/api/admin/listings/batch',{ids:[id,99999],moderation:'approved'})).status,404);
  assert.equal((await f.q('SELECT moderation FROM listings WHERE id=?').get(id)).moderation,'pending');
  assert.equal((await a.post('/api/admin/listings/batch',{ids:[id],moderation:'rejected',note:''})).status,400);
  await a.post('/api/admin/listings/batch',{ids:[id],moderation:'rejected',note:'Недостаточно описания'});
  assert.equal((await b.post(`/api/listings/${id}/appeals`,{reason:'Описание полное'})).status,404);
  assert.equal((await s.post(`/api/listings/${id}/appeals`,{reason:'Описание полное'})).status,200);
  assert.equal((await s.post(`/api/listings/${id}/appeals`,{reason:'Повторная жалоба'})).status,409);
  const appeal=(await a.get('/api/admin/appeals')).data.items[0];
  assert.equal((await b.patch(`/api/admin/appeals/${appeal.id}`,{status:'accepted',response:'Проверено'})).status,403);
  await a.patch(`/api/admin/appeals/${appeal.id}`,{status:'accepted',response:'Описание проверено'});
  assert.equal((await s.get('/api/appeals')).data.items[0].status,'accepted');
  assert.equal((await f.anon.get('/api/listings')).data.items.length,1);
  assert.ok((await a.get('/api/admin')).data.log.some(l=>l.action==='appeal-accepted'));
});

test('v2 migration creates a backup and preserves existing reviews and rows',async t=>{
  const root=path.resolve(os.tmpdir()),dir=fs.mkdtempSync(path.join(root,'ryadom-migration-')),file=path.join(dir,'test.db');
  t.after(()=>{assert.equal(path.dirname(dir),root);fs.rmSync(dir,{recursive:true,force:true});});
  let db=openDb(file);db.exec(`INSERT INTO users(id,name,email,password_hash,city,created_at) VALUES(1,'One','one@test','hash','Казань',1),(2,'Two','two@test','hash','Казань',1);
    INSERT INTO reviews(seller_id,author_id,rating,text,created_at) VALUES(1,2,5,'legacy',1);
    ALTER TABLE reviews DROP COLUMN deal_id; ALTER TABLE reviews DROP COLUMN reply; ALTER TABLE reviews DROP COLUMN hidden;
    ALTER TABLE reports DROP COLUMN review_id; ALTER TABLE listings DROP COLUMN published_price; ALTER TABLE listings DROP COLUMN price_revision;
    DROP TABLE seller_follows; DROP TABLE offers; DROP TABLE deals; DROP TABLE appeals; PRAGMA user_version=2;`);db.close();
  db=openDb(file);assert.equal(db.prepare('SELECT text FROM reviews').get().text,'legacy');assert.equal(db.prepare('PRAGMA user_version').get().user_version,3);db.close();
  assert.ok(fs.existsSync(file+'.before-v3.bak'));
});

test('selection respects publication, deduplication, city and age filters', async t => {
  const f = await fixture(t, {moderationRequired:false});
  const seller = await f.register('selection');
  const create = async price => (await seller.post('/api/listings', listing({price}))).data.listing.id;
  const first = await create(100);
  const second = await create(0);
  const third = await create(200);
  const ids = async path => (await f.anon.get('/api/' + path)).data.items.map(l => l.id);
  await f.q('UPDATE listings SET created_at=? WHERE id=?').run(Date.now()-2*86400000,first);
  await f.q("UPDATE listings SET moderation='pending' WHERE id=?").run(third);
  assert.deepEqual(await ids('listings?days=1'),[second]);
  assert.deepEqual(await ids('listings?max=0'),[second]);
  assert.deepEqual(await ids('selection?mode=history&ids='+[first,third,second,first]),[first,second]);
  assert.deepEqual(await ids('selection?mode=picks&ids='+first),[second]);
  assert.deepEqual(await ids('selection?mode=popular&city=Москва'),[]);
  await f.q('UPDATE listings SET expires_at=1 WHERE id=?').run(first);
  assert.deepEqual(await ids('selection?mode=compare&ids='+[first,second]),[second]);
  await f.q('UPDATE users SET blocked=1 WHERE id=?').run(seller.id);
  assert.deepEqual(await ids('selection?mode=history&ids='+second),[]);
});

test('storefront addresses are unique and survive unrelated profile updates',async t=>{
  const f=await fixture(t);
  const a=await f.register('artist'),b=await f.register('second');
  const profile={name:'Анна',city:'Казань',handle:'Shop_Anna',cover:'forest'};
  assert.equal((await a.patch('/api/me/profile',profile)).status,200);
  assert.equal((await b.patch('/api/me/profile',{...profile,handle:'shop_anna'})).status,409);
  assert.equal((await a.patch('/api/me/profile',{name:'Анна',city:'Москва'})).data.user.cover,'forest');
  assert.equal((await f.anon.get('/api/storefront?handle=shop_anna')).data.id,a.id);
  assert.equal((await a.patch('/api/me/profile',{...profile,handle:'не подходит'})).status,400);
  assert.equal((await a.patch('/api/me/profile',{...profile,handle:''})).status,200);
  assert.equal((await f.anon.get('/api/storefront?handle=shop_anna')).status,404);
});

test('schedule respects approval, defers notifications and publishes once', async t => {
  const f=await fixture(t,{moderationRequired:true});
  const s=await f.register('seller'), b=await f.register('buyer'), a=await f.register('admin');
  await f.q("UPDATE users SET role='admin' WHERE id=?").run(a.id);
  const publishAt=Date.now()+3600000;
  const id=(await s.post('/api/listings',listing({publishAt}))).data.listing.id;
  assert.equal((await b.get('/api/listings/'+id)).status,404);
  assert.ok((await a.get('/api/admin')).data.listings.some(l=>l.id===id));
  await b.post('/api/searches',{name:'Велосипеды',filters:{category:'hobby'}});
  await b.call('PUT','/api/follows/'+s.id);
  await a.patch('/api/admin/listings/'+id,{moderation:'approved'});
  await f.app.maintenance({now:publishAt-1});
  assert.equal((await b.get('/api/listings')).data.total,0);
  assert.equal((await b.get('/api/listings/'+id+'/qr')).status,404);
  assert.equal((await b.get('/api/notifications')).data.items.length,0);
  await f.app.maintenance({now:publishAt});
  await f.app.maintenance({now:publishAt+500});
  const live=(await b.get('/api/listings/'+id)).data.listing;
  assert.equal(live.status,'active');
  assert.equal(live.expiresAt,publishAt+30*86400000);
  assert.equal((await b.get('/api/notifications')).data.items.length,2);
});

test('scheduled changes, moderation delays, blocked users and deletion',async t=>{
  const f=await fixture(t,{moderationRequired:true}), s=await f.register('later');
  const publishAt=Date.now()+3600000;
  assert.equal((await s.post('/api/listings',listing({publishAt:1}))).status,400);
  const id=(await s.post('/api/listings',listing({publishAt}))).data.listing.id;
  const url='/api/listings/'+id;
  assert.equal((await s.patch(url,{publishAt:publishAt+1000})).data.listing.publishAt,publishAt+1000);
  await f.app.maintenance({now:publishAt+5000});
  assert.equal((await s.get(url)).data.listing.status,'scheduled');
  await f.q("UPDATE listings SET moderation='approved'").run();
  await f.q("UPDATE users SET blocked=1").run();
  await f.app.maintenance({now:publishAt+6000});
  assert.equal((await f.q('SELECT status FROM listings').get()).status,'scheduled');
  await f.q("UPDATE users SET blocked=0").run();
  await s.call('DELETE',url);
  await f.app.maintenance({now:publishAt+7000});
  assert.equal((await s.get(url)).status,404);
});

test('batch upload is atomic, identifies invalid rows and respects moderation',async t=>{
  const f=await fixture(t,{moderationRequired:true}), s=await f.register('bulk');
  const path='/api/listings/import';
  const bad=await s.post(path,{items:[listing(),listing({title:''})]});
  assert.equal(bad.status,400);
  assert.match(bad.data.error,/Строка 3/);
  assert.equal((await f.q('SELECT count(*) n FROM listings').get()).n,0);
  const response=await s.post(path,{items:[listing(),listing({price:0})]});
  assert.equal(response.status,201);
  assert.equal(response.data.ids.length,2);
  assert.equal((await f.anon.get('/api/listings')).data.total,0);
  assert.ok((await s.get('/api/me/listings')).data.items.every(l=>l.moderation==='pending'));
});

test('bundle composition and exchange terms are searchable, validated and editable',async t=>{
  const f=await fixture(t,{moderationRequired:false}),seller=await f.register('bundle');
  const attrs={bundle:'Рама\nКолёса',exchange:'На самокат'};
  const add=attributes=>seller.post('/api/listings',listing({attributes}));
  assert.equal((await add({bundle:'Рама'})).status,400);
  assert.equal((await add({exchange:'x'.repeat(301)})).status,400);
  const {id}= (await add(attrs)).data.listing;
  await add({});
  for(const query of ['format=exchange','format=bundle','q=колеса','q=самокат']){
    const items=(await f.anon.get('/api/listings?'+query)).data.items;
    assert.deepEqual(items.map(l=>l.id),[id]);
    assert.deepEqual(items[0].attributes,attrs);
  }
  await seller.patch('/api/listings/'+id,{attributes:{}});
  assert.equal((await f.anon.get('/api/listings?format=bundle')).data.total,0);
});

test('scheduled publication survives a restart and grants a full term after late approval', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ryadom-restart-'));
  let app;
  t.after(async()=>{
    if(app) await app.close();
    fs.rmSync(dir,{recursive:true,force:true});
  });
  async function start() {
    app=await createTestApp({legacy:true,dataDir:dir,moderationRequired:true,listingDays:10,sendMail:async()=>{}});
    await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
    return 'http://127.0.0.1:'+app.server.address().port;
  }
  const base=await start();
  const headers={'Content-Type':'application/json'};
  const response=await fetch(base+'/api/auth/register',{method:'POST',headers,body:JSON.stringify({
    name:'Продавец',city:'Казань',email:'later@example.test',password:'password123'
  })});
  assert.equal(response.status,201);
  headers.Cookie=response.headers.get('set-cookie').split(';')[0];
  const due=Date.now()+3600000;
  const post=await fetch(base+'/api/listings',{method:'POST',headers,body:JSON.stringify(listing({publishAt:due}))});
  assert.equal(post.status,201);
  await app.close();
  app=null;
  const next=await start();
  await app.maintenance({now:due});
  assert.equal((await (await fetch(next+'/api/listings')).json()).total,0);
  await app.db.prepare("UPDATE listings SET moderation='approved'").run();
  const release=due+86400000;
  await app.maintenance({now:release});
  const feed=await (await fetch(next+'/api/listings')).json();
  assert.equal(feed.total,1);
  assert.equal(feed.items[0].expiresAt,release+10*86400000);
});

test('quotes and reactions stay in one chat, including older pages and blocked participants',async t=>{
  const f=await fixture(t),s=await f.register('seller'),a=await f.register('alpha'),b=await f.register('beta');
  const id=(await s.post('/api/listings',listing())).data.listing.id;
  const url='/api/conversations/'+await chat(a,id),second='/api/conversations/'+await chat(b,id);
  const messageId=(await s.get(url)).data.messages[0].id;
  const react={messageId,emoji:'👍'};
  assert.equal((await b.call('PUT',url+'/reactions',react)).status,404);
  assert.equal((await s.call('PUT',second+'/reactions',react)).status,404);
  assert.equal((await s.post(second+'/messages',{text:'test',replyTo:messageId})).status,404);
  await s.call('PUT',url+'/reactions',react);
  await s.call('PUT',url+'/reactions',{...react,emoji:'❤️'});
  assert.deepEqual((await a.get(url)).data.marks,[{id:messageId,mine:false,emoji:'❤️'}]);
  await s.call('PUT',url+'/reactions',{messageId,emoji:null});
  for(let i=0;i<51;i++) await s.post(url+'/messages',{text:'message '+i});
  await s.post(url+'/messages',{text:'Ответ',replyTo:messageId});
  const result=(await a.get(url)).data;
  assert.equal(result.messages.length,50);
  assert.equal(result.marks.length,0);
  assert.deepEqual(result.messages.at(-1).reply,{id:messageId,mine:true,text:'Хочу купить'});
  await s.call('PUT',url+'/presence',{typing:true});
  assert.equal((await a.get(url)).data.typing,true);
  assert.equal((await b.get(second)).data.online,false);
  await s.call('PUT',url+'/presence',{active:false});
  assert.equal((await a.get(url)).data.online,false);
  await s.call('PUT',url+'/presence',{typing:true});
  await a.call('PUT','/api/blocks/'+s.id);
  assert.equal((await a.get(url)).data.online,false);
  assert.equal((await s.call('PUT',url+'/reactions',react)).status,403);
  assert.equal((await s.call('PUT',url+'/presence',{typing:true})).status,403);
});

test('meetings need a future time, a place and agreement by the other participant',async t=>{
  const f=await fixture(t),s=await f.register('seller'),a=await f.register('alpha'),b=await f.register('beta');
  const id=(await s.post('/api/listings',listing())).data.listing.id;
  const url='/api/conversations/'+await chat(a,id);
  const body={kind:'meeting',place:'У входа в музей',starts:Date.now()+3600000};
  assert.equal((await a.post(url+'/plans',{...body,starts:1})).status,400);
  assert.equal((await a.post(url+'/plans',{...body,place:' '})).status,400);
  const plan=url+'/plans/'+(await s.post(url+'/plans',body)).data.id;
  assert.equal((await s.patch(plan,{status:'accepted'})).status,403);
  assert.equal((await b.patch(plan,{status:'accepted'})).status,404);
  assert.equal((await a.patch(plan,{status:'accepted'})).status,200);
  assert.equal((await a.get(url)).data.plans[0].place,body.place);
  assert.equal((await a.patch(plan,{status:'cancelled'})).status,200);
  assert.equal((await s.get(url)).data.plans.length,0);
});

test('rental calendar protects inclusive dates, quotes cost and allows cancellation after blocking',async t=>{
  const f=await fixture(t),s=await f.register('seller'),a=await f.register('alpha'),b=await f.register('beta');
  const id=(await s.post('/api/listings',listing({attributes:{kind:'rental'}}))).data.listing.id;
  const item='/api/listings/'+id;
  const x='/api/conversations/'+await chat(a,id),y='/api/conversations/'+await chat(b,id);
  const day=86400000, starts=(Math.floor(Date.now()/day)+3)*day, ends=starts+day;
  const request={kind:'rental',starts,ends};
  assert.equal((await a.post(x+'/plans',{...request,ends:starts-1})).status,400);
  assert.equal((await s.post(x+'/reserve')).status,409);
  const first=await a.post(x+'/plans',request);
  assert.equal(first.data.total,2000);
  const overlapping=await b.post(y+'/plans',{...request,starts:ends});
  const decisions=await Promise.all([x+'/plans/'+first.data.id,y+'/plans/'+overlapping.data.id].map(p=>s.patch(p,{status:'accepted'})));
  assert.deepEqual(decisions.map(r=>r.status).sort(),[200,409]);
  const winner=decisions[0].status===200;
  const dates=(await f.anon.get(item)).data.unavailable;
  assert.deepEqual(dates,[{starts:winner?starts:ends,ends}]);
  assert.equal((await s.call('DELETE',item)).status,409);
  assert.equal((await s.patch(item,{price:500})).status,409);
  await s.call('PUT','/api/blocks/'+(winner?a:b).id);
  assert.equal((await s.patch(winner?x+'/plans/'+first.data.id:y+'/plans/'+overlapping.data.id,{status:'cancelled'})).status,200);
  assert.deepEqual((await f.anon.get(item)).data.unavailable,[]);
});

test('wanted listings have a separate filter and do not trigger sale reservations',async t=>{
  const f=await fixture(t),s=await f.register('seller'),b=await f.register('buyer');
  const id=(await s.post('/api/listings',listing({attributes:{kind:'wanted'}}))).data.listing.id;
  await s.post('/api/listings',listing());
  assert.deepEqual((await b.get('/api/listings?format=wanted')).data.items.map(l=>l.id),[id]);
  assert.equal((await b.get('/api/listings?format=rental')).data.total,0);
  const url='/api/conversations/'+await chat(b,id);
  assert.equal((await b.post(url+'/offers',{amount:40})).status,409);
  assert.equal((await s.patch('/api/listings/'+id,{attributes:{kind:'rental'}})).status,409);
});

test('rental price changes require a new quote and cancellation releases the day',async t=>{
  const f=await fixture(t),s=await f.register('seller'),a=await f.register('alpha');
  const id=(await s.post('/api/listings',listing({attributes:{kind:'rental'}}))).data.listing.id;
  const url='/api/conversations/'+await chat(a,id)+'/plans';
  const starts=(Math.floor(Date.now()/86400000)+1)*86400000;
  const request={kind:'rental',starts,ends:starts,expectedPrice:1000};
  const pending=url+'/'+(await a.post(url,request)).data.id;
  assert.equal((await s.patch('/api/listings/'+id,{price:500})).status,200);
  assert.equal((await s.patch(pending,{status:'accepted'})).status,409);
  assert.equal((await s.patch(pending,{status:'rejected'})).status,200);
  assert.equal((await a.post(url,request)).status,409);
  const updated={...request,expectedPrice:500};
  const plan=await a.post(url,updated);
  assert.equal(plan.data.total,500);
  assert.equal((await s.patch(url+'/'+plan.data.id,{status:'accepted'})).status,200);
  assert.equal((await a.patch(url+'/'+plan.data.id,{status:'cancelled'})).status,200);
  assert.equal((await a.post(url,updated)).status,201);
});

test('neighbors filter by city, district and format, urgency expires independently',async t=>{
  const f=await fixture(t),s=await f.register('local'),b=await f.register('guest');
  const district='Центр';
  const create=(kind,price=0)=>s.post('/api/listings',listing({district,price,attributes:{kind,urgent:kind==='task'}}));
  assert.equal((await create('found',100)).status,400);
  const id=(await create('task',120)).data.listing.id;
  for(const kind of ['group','lost','found']) assert.equal((await create(kind)).status,201);
  await create('wanted');
  const total=async query=>(await b.get('/api/listings?'+query)).data.total;
  assert.equal(await total('format=neighbors&district=Центр&city=Казань'),4);
  assert.equal(await total('format=neighbors&city=Москва'),0);
  assert.equal(await total('format=group'),1);
  assert.equal(await total('format=urgent'),1);
  assert.equal(await total('max=0'),0);
  assert.equal(await total('format=found&max=0'),1);
  await f.q('UPDATE listings SET created_at=? WHERE id=?').run(Date.now()-3*86400000,id);
  assert.equal(await total('format=urgent'),0);
  assert.equal((await s.patch('/api/listings/'+id,{status:'sold'})).status,409);
  assert.equal((await s.post('/api/conversations/'+await chat(b,id)+'/reserve')).status,409);
});

test('discounts use the last public price and exclude other formats',async t=>{
  const f=await fixture(t),s=await f.register('retail');
  const total=async()=>(await s.get('/api/listings?format=discount')).data.total;
  const url='/api/listings/'+(await s.post('/api/listings',listing())).data.listing.id;
  const rental='/api/listings/'+(await s.post('/api/listings',listing({attributes:{kind:'rental'}}))).data.listing.id;
  await s.patch(rental,{price:10});
  assert.equal(await total(),0);
  await s.patch(url,{price:850});
  assert.equal(await total(),1);
  await s.patch(url,{title:'Новая цена велосипеда'});
  assert.equal(await total(),1);
  await s.patch(url,{price:950});
  assert.equal(await total(),0);
});

test('multiple shops share one seller and only display active stock',async t=>{
  const f=await fixture(t),a=await f.register('storeone'),b=await f.register('storetwo');
  const add=(seller,store)=>seller.post('/api/listings',listing({attributes:{store}}));
  const first=await add(a,'Спорт');
  await add(a,'Книги');
  await add(b,'Спорт');
  assert.equal((await add(a,'x')).status,400);
  assert.equal((await a.get('/api/me/stores')).data.names.length,2);
  const stores=async()=>(await b.get('/api/users/'+a.id)).data.stores;
  assert.equal((await stores()).length,2);
  const list=await b.get('/api/listings?seller='+a.id+'&store=Спорт');
  assert.deepEqual(list.data.items.map(i=>i.id),[first.data.listing.id]);
  await a.patch('/api/listings/'+first.data.listing.id,{status:'archived'});
  assert.deepEqual(await stores(),[{name:'Книги',total:1}]);
});

test('seller activity notifications count milestones once and hide viewer identities',async t=>{
  const f=await fixture(t),s=await f.register('retailer'),b=await f.register('buyer');
  const id=(await s.post('/api/listings',listing())).data.listing.id;
  const url='/api/favorites/'+id;
  await s.call('PUT',url);
  const notices=async()=>(await s.get('/api/notifications')).data.items.filter(n=>n.kind==='activity');
  assert.equal((await notices()).length,0);
  await b.call('PUT',url);
  await b.call('DELETE',url);
  await b.call('PUT',url);
  assert.equal((await notices()).length,1);
  await f.q('UPDATE listings SET views=9 WHERE id=?').run(id);
  await b.get('/api/listings/'+id);
  await b.get('/api/listings/'+id);
  assert.equal((await notices()).length,2);
  assert.ok((await notices()).every(n=>!n.text.includes('buyer')));
});

test('video references are scoped to owner and purpose, backup retains clips',async t=>{
  const f=await fixture(t),a=await f.register('videoowner'),b=await f.register('recipient');
  const filename='a'.repeat(32)+'.webm', audio='b'.repeat(32)+'.ogg';
  for(const name of [filename,audio]) await f.q('INSERT INTO uploads(filename,user_id,private,created_at) VALUES(?,?,?,?)').run(name,a.id,Number(name===audio),Date.now());
  const video='/uploads/'+filename,voice='/uploads/'+audio;
  const item=listing({attributes:{video}});
  assert.equal((await b.post('/api/listings',item)).status,400);
  assert.equal((await a.post('/api/listings',listing({photos:[video]}))).status,400);
  assert.equal((await a.post('/api/listings',listing({attributes:{video:voice}}))).status,400);
  const id=(await a.post('/api/listings',item)).data.listing.id;
  const url='/api/conversations/'+await chat(b,id)+'/messages';
  assert.equal((await a.post(url,{attachments:[video]})).status,400);
  assert.equal((await b.post(url,{attachments:[voice]})).status,400);
  assert.equal((await a.post(url,{attachments:[voice]})).status,201);
  const {referencedUploads}=await import('../server/backups.js');
  assert.deepEqual(await referencedUploads(f.app.db),new Set([filename,audio]));
});

test('device list, TOTP setup, one-time recovery and login notices',async t=>{
  const f=await fixture(t),u=await f.register('device');
  const login={email:'device@example.test',password:'password123'};
  const password=login.password;
  const second=f.anon;
  assert.equal((await second.post('/api/auth/login',login)).status,200);
  const devices=(await u.get('/api/account')).data.devices;
  assert.equal(devices.length,2);
  assert.equal((await u.call('DELETE','/api/account/devices/'+devices.find(d=>!d.current).id)).status,200);
  assert.equal((await second.get('/api/me')).data.user,null);
  const setup=await u.post('/api/account/factor',{password});
  assert.ok(setup.data.secret);
  const {TOTP}=await import('otpauth');
  const code=new TOTP({secret:setup.data.secret}).generate();
  const activated=await u.post('/api/account/factor',{password,code});
  assert.ok(activated.data.recovery);
  assert.equal((await second.post('/api/auth/login',login)).status,400);
  assert.equal((await second.post('/api/auth/login',{...login,code:activated.data.recovery})).status,200);
  assert.equal((await second.get('/api/account')).data.factor,false);
  assert.equal((await second.get('/api/notifications')).data.items.filter(i=>i.kind==='login').length,2);
});

test('phone confirmation and manual identity checks expose only badges',async t=>{
  let token;
  const f=await fixture(t,{sendSms:async(phone,code)=>{token=code;}});
  const u=await f.register('verified'),admin=await f.register('desk');
  const password='password123';
  await f.q("UPDATE users SET role='admin' WHERE id=?").run(admin.id);
  await f.q('UPDATE users SET email_verified=1 WHERE id=?').run(u.id);
  assert.equal((await u.post('/api/account/phone',{password,phone:'+12025550125'})).status,200);
  assert.equal((await u.post('/api/account/phone',{password,code:token})).status,200);
  await u.post('/api/account/identity',{reference:'CASE-1002'});
  const {checks}= (await admin.get('/api/admin/desk')).data;
  assert.equal((await admin.post('/api/admin/desk',{id:checks[0].id,action:'verified',note:'Оператор сверил заявку'})).status,200);
  const {user}= (await f.anon.get('/api/users/'+u.id)).data;
  assert.ok(user.phoneVerified&&user.identityVerified);
  assert.equal(user.phone,undefined);
});

test('dispute pauses confirmation and shipping must be acknowledged before demo release',async t=>{
  const f=await fixture(t,{config:{DEMO_SETTLEMENT:'1'}}),s=await f.register('owner'),b=await f.register('shopper'),a=await f.register('helper');
  await f.q("UPDATE users SET role='admin' WHERE id=?").run(a.id);
  const item=(await s.post('/api/listings',listing())).data.listing;
  const url='/api/conversations/'+await chat(b,item.id);
  const d=(await s.post(url+'/reserve')).data.deal;
  const path='/api/deals/'+d.id,service=path+'/service';
  assert.equal((await b.post(service,{action:'hold'})).status,200);
  assert.equal((await s.post(service,{action:'ship',carrier:'СДЭК',tracking:'TEST-12345'})).status,200);
  assert.equal((await s.patch(path,{action:'confirm'})).status,409);
  assert.equal((await b.post(service,{action:'dispute',reason:'Нужно уточнить адрес'})).status,200);
  assert.equal((await b.patch(path,{action:'cancel'})).status,409);
  const {disputes}= (await a.get('/api/admin/desk')).data;
  assert.equal((await a.post('/api/admin/desk',{action:'resolve',id:disputes[0].id,note:'Адрес согласован'})).status,200);
  assert.equal((await b.post(service,{action:'received'})).status,200);
  for(const u of [b,s]) assert.equal((await u.patch(path,{action:'confirm'})).status,200);
  const {hold}=(await b.get(url+'/trade')).data.service;
  assert.equal(hold.status,'released');
  assert.equal(hold.fee,30);
});

test('vouchers and referrals credit once, district placements and banner respect filters',async t=>{
  const f=await fixture(t),s=await f.register('boost'),a=await f.register('manager');
  await f.q("UPDATE users SET role='admin' WHERE id=?").run(a.id);
  const {invite}= (await s.get('/api/business')).data;
  const reg=await f.anon.post('/api/auth/register',{name:'Друг',password:'password123',email:'friend@example.test',invite});
  await f.q('UPDATE users SET email_verified=1 WHERE id=?').run(reg.data.user.id);
  await f.anon.post('/api/listings',listing());
  assert.equal((await s.get('/api/business')).data.credits,10);
  assert.equal((await a.post('/api/admin/desk',{action:'voucher',code:'LOCAL',amount:300,uses:2})).status,200);
  for(const status of [200,409]) assert.equal((await s.post('/api/business/redeem',{code:'local'})).status,status);
  const item=(await s.post('/api/listings',listing({district:'Центр'}))).data.listing.id;
  for(const [kind,cost] of Object.entries({plus:50,business:75,local:7,banner:24,highlight:8,vip:20,bump:4})) {
    assert.equal((await s.post('/api/business/place',{kind,item,cost})).status,200,kind);
  }
  assert.equal((await s.post('/api/business/place',{kind:'vip',item,cost:20})).status,409);
  assert.equal((await a.get('/api/listings?city=Москва')).data.banner,null);
  const feed=await a.get('/api/listings?city=Казань&district=Центр');
  assert.equal(feed.data.banner.id,item);
  assert.equal(feed.data.items[0].id,item);
  assert.equal((await s.get('/api/business')).data.credits,122);
});

test('draft advice, duplicate review, filters and indexed public pages',async t=>{
  const f=await fixture(t),s=await f.register('assist'),b=await f.register('local');
  const url='/api/listings';
  for(const price of [400,700,1500]) await s.post(url,listing({price}));
  const result=(await b.post('/api/assist',listing({title:'Веласипед'}))).data;
  assert.equal(result.median,700);
  assert.equal(result.category,'hobby');
  assert.equal((await f.q('SELECT COUNT(*) n FROM review_queue').get()).n,2);
  const {smartQuery}=await import('../public/guide.js');
  assert.deepEqual(smartQuery('велосипед до 5 тыс в Казани',{cities:['Казань']}),{q:'велосипед',max:5000,city:'Казань'});
  const xml=await (await fetch(f.base+'/sitemap.xml')).text();
  assert.match(xml,/item\/1/);
  assert.match(await (await fetch(f.base+'/item/1')).text(),/Велосипед/);
  await s.patch(url+'/1',{status:'archived'});
  assert.equal((await fetch(f.base+'/item/1')).status,404);
});

test('public PostgreSQL rehearsal copies active stock once without overwriting a table',async t=>{
  const f=await fixture(t,{legacy:true}),s=await f.register('transfer');
  await s.post('/api/listings',listing());
  await s.post('/api/listings',listing({publishAt:Date.now()+3600000}));
  const {PGlite}=await import('@electric-sql/pglite');
  const {exportCatalog}=await import('../server/catalog-pg.js');
  const client=new PGlite();
  try {
    assert.equal(await exportCatalog(f.app.db,client),1);
    await assert.rejects(exportCatalog(f.app.db,client));
    const {rows}=await client.query('SELECT * FROM ryadom_public_catalog');
    assert.equal(rows[0].title,listing().title);
    assert.equal(rows[0].user_id,undefined);
  } finally {await client.close();}
});

test('external services stay optional, Google linking starts only when configured',async t=>{
  const local=await fixture(t,{config:{}});
  const u=await local.register('optional');
  assert.equal((await u.post('/api/account/google')).status,503);
  assert.equal((await u.post('/api/account/phone')).status,503);
  assert.equal((await u.post('/api/assist',{cloud:true})).status,503);
  const f=await fixture(t,{config:{GOOGLE_CLIENT_ID:'example.test',GOOGLE_CLIENT_SECRET:'fixture'}});
  const start=await f.anon.post('/api/account/google');
  assert.equal(new URL(start.data.url).hostname,'accounts.google.com');
  assert.equal((await f.anon.get('/api/me')).data.user,null);
});

test('remote helper receives text only on explicit request and returns suggestions without publishing',async t=>{
  const f=await fixture(t,{config:{AI_URL:'https://fixture.invalid/completions',AI_MODEL:'fixture',AI_KEY:'unused'}});
  const u=await f.register('suggest');
  const original=globalThis.fetch;
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if(url!=='https://fixture.invalid/completions') return original(url,options);
    calls.push(JSON.parse(options.body));
    const content=JSON.stringify({title:'Телефон',category:'electronics',description:'Осмотрите устройство при встрече',attributes:{brand:'Apple'},advice:'Добавьте модель'});
    return Response.json({choices:[{message:{content}}]});
  });
  await u.post('/api/assist',{title:'Телефон'});
  assert.equal(calls.length,0);
  const r=await u.post('/api/assist',{title:'Телефон',cloud:true});
  assert.equal(calls.length,1);
  assert.equal(r.data.attributes.brand,'Apple');
  assert.equal((await u.get('/api/me/listings')).data.items.length,0);
});

test('browser push subscription can be enabled and disabled without a live send',async t=>{
  const {generateVAPIDKeys}=await import('web-push');
  const keys=generateVAPIDKeys();
  const config={VAPID_SUBJECT:'mailto:test@example.test',VAPID_PRIVATE_KEY:keys.privateKey,VAPID_PUBLIC_KEY:keys.publicKey};
  const f=await fixture(t,{config}),u=await f.register('pushuser');
  const subscription={endpoint:'https://fcm.googleapis.com/fcm/send/test-only',keys:{p256dh:keys.publicKey,auth:'a'.repeat(22)}};
  const meta=(await u.get('/api/meta')).data;
  assert.equal(meta.pushKey,keys.publicKey);
  assert.equal((await u.post('/api/account/push',{subscription})).status,200);
  assert.equal((await u.post('/api/account/push',{subscription,remove:true})).status,200);
  assert.equal((await f.q('SELECT count(*) n FROM push_devices').get()).n,0);
});
