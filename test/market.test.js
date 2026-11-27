import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createApp} from '../server/app.js';
import {openDb} from '../server/db.js';

async function fixture(t,over={}) {
  const root=path.resolve(os.tmpdir()),dir=fs.mkdtempSync(path.join(root,'ryadom-market-'));
  const app=createApp({dataDir:dir,abuseProtection:false,sendMail:async()=>{},...over});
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
  f.q("UPDATE users SET role='admin' WHERE id=?").run(a.id);
  assert.equal((await b.call('PUT',`/api/follows/${s.id}`)).status,200);
  assert.equal((await s.call('PUT',`/api/follows/${s.id}`)).status,400);
  const id=(await s.post('/api/listings',listing())).data.listing.id;
  assert.equal((await b.get('/api/notifications')).data.items.length,0);
  await a.patch(`/api/admin/listings/${id}`,{moderation:'approved'});
  assert.equal((await b.get('/api/notifications')).data.items.length,1);
  await b.call('PUT',`/api/favorites/${id}`);
  await s.patch(`/api/listings/${id}`,{price:700});
  assert.equal((await b.get('/api/notifications')).data.items.length,1);
  await a.patch(`/api/admin/listings/${id}`,{moderation:'approved'});
  await a.patch(`/api/admin/listings/${id}`,{moderation:'approved'});
  assert.equal((await b.get('/api/notifications')).data.items.length,2);
  assert.match((await b.get('/api/notifications')).data.items[0].text,/1000.*700/);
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
  assert.equal(f.q("SELECT COUNT(*) n FROM deals WHERE status='reserved'").get().n,1);
  assert.equal((await b.get(`/api/listings/${id}`)).data.listing.status,'reserved');
  assert.equal((await s.patch(`/api/listings/${id}`,{status:'sold'})).status,409);
  assert.equal((await s.call('DELETE',`/api/listings/${id}`)).status,409);
  assert.equal((await b.get('/api/listings')).data.items.length,0);
});

test('two confirmations gate reviews, seller replies, reports and hiding affect ratings',async t=>{
  const f=await fixture(t),s=await f.register('seller'),b=await f.register('buyer'),a=await f.register('admin');f.q("UPDATE users SET role='admin' WHERE id=?").run(a.id);
  const id=(await s.post('/api/listings',listing())).data.listing.id,c=await chat(b,id);
  const d=(await s.post(`/api/conversations/${c}/reserve`)).data.deal;
  // The publication deadline must not prevent completion of an existing reservation.
  f.q('UPDATE listings SET expires_at=? WHERE id=?').run(Date.now()-1000,id);
  assert.equal((await a.patch(`/api/deals/${d.id}`,{action:'confirm'})).status,404);
  await s.patch(`/api/deals/${d.id}`,{action:'confirm'});
  assert.equal((await b.post(`/api/users/${s.id}/reviews`,{rating:5})).status,403);
  await b.patch(`/api/deals/${d.id}`,{action:'confirm'});
  assert.equal((await b.get(`/api/listings/${id}`)).data.listing.status,'sold');
  assert.equal((await b.post(`/api/users/${s.id}/reviews`,{rating:5,text:'Отлично',dealId:d.id})).status,201);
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
  f.q("UPDATE listings SET moderation='pending'").run();
  assert.equal((await f.anon.get('/api/search/suggestions?'+query)).data.correction,null);
  f.q("UPDATE listings SET moderation='approved'").run();f.q('UPDATE users SET blocked=1 WHERE id=?').run(s.id);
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
  const f=await fixture(t,{moderationRequired:true}),s=await f.register('seller'),b=await f.register('buyer'),a=await f.register('admin');f.q("UPDATE users SET role='admin' WHERE id=?").run(a.id);
  const id=(await s.post('/api/listings',listing())).data.listing.id;
  assert.equal((await a.post('/api/admin/listings/batch',{ids:[id,99999],moderation:'approved'})).status,404);
  assert.equal(f.q('SELECT moderation FROM listings WHERE id=?').get(id).moderation,'pending');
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
