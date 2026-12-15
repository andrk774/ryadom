import { listingFilters } from './fields.js';
import { normalizeText } from './db.js';

// Bounded edit distance, including transposed neighbouring letters.
export function editDistance(a, b) {
  const rows = Array.from({length:a.length+1}, () => Array(b.length+1).fill(0));
  for (let i=0;i<=a.length;i++) rows[i][0]=i;
  for (let j=0;j<=b.length;j++) rows[0][j]=j;
  for(let i=1;i<=a.length;i++) for(let j=1;j<=b.length;j++) {
    rows[i][j]=Math.min(rows[i-1][j]+1,rows[i][j-1]+1,rows[i-1][j-1]+Number(a[i-1]!==b[j-1]));
    if(i>1&&j>1&&a[i-1]===b[j-2]&&a[i-2]===b[j-1]) rows[i][j]=Math.min(rows[i][j],rows[i-2][j-2]+1);
  }
  return rows[a.length][b.length];
}

export function installMarket({service,route,q,db,fail,requireUser,getListing,getOwnListing,getConversation,addMessage,operations,serialize,limit,listingDays}) {
  const str = v => typeof v === 'string' ? v.trim() : '';
  const transaction = fn => db.transaction(async()=>{
    await db.lock('market');
    return fn();
  });
  const admin = ctx => {const u=requireUser(ctx);if(u.role!=='admin')fail(403,'Доступ только для модератора');return u;};
  const reason = value => {const s=str(value);if(s.length<5||s.length>1000)fail(400,'Причина: от 5 до 1000 символов');return s;};
  const audit = async (u,action,id,note='') => await q('INSERT INTO moderation_log(admin_id,action,target_id,note,created_at) VALUES(?,?,?,?,?)').run(u.id,action,id,note,Date.now());
  async function notify(user,id,text,key) {
    await q("INSERT INTO notifications(user_id,listing_id,text,kind,dedupe_key,created_at) VALUES(?,?,?,'listing',?,?) ON CONFLICT DO NOTHING").run(user,id,text,key,Date.now());
  }
  async function published(id) {
    const l=await q("SELECT l.* FROM listings l JOIN users u ON u.id=l.user_id WHERE l.id=? AND l.status='active' AND l.moderation='approved' AND l.expires_at>? AND u.blocked=0").get(id,Date.now());
    if(!l)return;
    for(const f of await q('SELECT f.* FROM seller_follows f JOIN users u ON u.id=f.user_id WHERE seller_id=? AND u.blocked=0 AND f.created_at<=?').all(l.user_id,l.created_at)) {
      if(!await operations.isBlocked(f.user_id,l.user_id)) await notify(f.user_id,id,`Новое объявление продавца: ${l.title}`,`follow:${f.user_id}:${id}`);
    }
    if(l.published_price!==null && l.price<l.published_price) {
      const revision=l.price_revision+1;
      for(const f of await q('SELECT f.user_id FROM favorites f JOIN users u ON u.id=f.user_id WHERE listing_id=? AND u.blocked=0').all(id)) {
        if(f.user_id!==l.user_id&&!await operations.isBlocked(f.user_id,l.user_id)) await notify(f.user_id,id,`${l.title}: цена снизилась с ${l.published_price} до ${l.price} ₽`,`price:${id}:${revision}:${f.user_id}`);
      }
      await q('UPDATE listings SET price_revision=? WHERE id=?').run(revision,id);
    }
    if (l.price !== l.published_price) {
      const record = q('INSERT INTO price_history(listing_id,price,recorded_at) VALUES(?,?,?)');
      if (l.published_price !== null && !await q('SELECT 1 FROM price_history WHERE listing_id=?').get(id)) {
        await record.run(id, l.published_price, l.created_at);
      }
      await record.run(id,l.price,Date.now());
    }
    await q('UPDATE listings SET published_price=? WHERE id=?').run(l.price,id);
  }
  route('GET','/api/follows',async ctx=>({items:await q('SELECT u.id,u.name,u.avatar,u.city FROM seller_follows f JOIN users u ON u.id=f.seller_id WHERE f.user_id=? AND u.blocked=0 ORDER BY f.created_at DESC').all(requireUser(ctx).id)}));
  route('PUT','/api/follows/:id',async ctx=>{
    const u=requireUser(ctx),id=Number(ctx.params.id);
    if(id===u.id)fail(400,'Нельзя подписаться на себя');
    if(!await q('SELECT 1 FROM users WHERE id=? AND blocked=0').get(id))fail(404,'Продавец не найден');
    if(await operations.isBlocked(u.id,id))fail(403,'Пользователь заблокирован');
    await limit(`follow:${u.id}`,60,60000);
    await q('INSERT INTO seller_follows VALUES(?,?,?) ON CONFLICT DO NOTHING').run(u.id,id,Date.now());return {ok:true};
  });
  route('DELETE','/api/follows/:id',async ctx=>{await q('DELETE FROM seller_follows WHERE user_id=? AND seller_id=?').run(requireUser(ctx).id,ctx.params.id);return {ok:true};});
  async function available(conv) {
    const l=await q('SELECT * FROM listings WHERE id=?').get(conv.listing_id);
    if(JSON.parse(l.attributes).kind) fail(409,'Обычная продажа недоступна для этого типа объявления');
    if(!['active','reserved'].includes(l.status)||l.moderation!=='approved'||(l.status==='active'&&l.expires_at<=Date.now()))fail(409,'Объявление недоступно для сделки');
    if(await operations.isBlocked(conv.buyer_id,conv.seller_id)||await q('SELECT 1 FROM users WHERE id IN (?,?) AND blocked=1').get(conv.buyer_id,conv.seller_id))fail(403,'Переписка заблокирована');
    return l;
  }
  async function reserve(conv) {
    await available(conv);
    const live=await q("SELECT * FROM deals WHERE listing_id=? AND status IN ('reserved','completed')").get(conv.listing_id);
    if(live) {if(live.conversation_id!==conv.id||live.status==='completed')fail(409,'Товар уже забронирован или продан');return live;}
    const now=Date.now();
    const id=Number((await q('INSERT INTO deals(conversation_id,listing_id,created_at,updated_at) VALUES(?,?,?,?)').run(conv.id,conv.listing_id,now,now)).lastInsertRowid);
    await q("UPDATE listings SET status='reserved',updated_at=? WHERE id=?").run(now,conv.listing_id);
    return await q('SELECT * FROM deals WHERE id=?').get(id);
  }
  route('GET','/api/conversations/:id/trade',async ctx=>{
    const u=requireUser(ctx),c=await getConversation(ctx.params.id,u);
    const l=await q('SELECT * FROM listings WHERE id=?').get(c.listing_id);
    const kind=JSON.parse(l.attributes).kind;
    const canTrade=!kind && l.status==='active'&&l.moderation==='approved'&&l.expires_at>Date.now()&&!await operations.isBlocked(c.buyer_id,c.seller_id)&&!await q('SELECT 1 FROM users WHERE id IN (?,?) AND blocked=1').get(c.buyer_id,c.seller_id);
    const deal=await q('SELECT * FROM deals WHERE conversation_id=? ORDER BY id DESC LIMIT 1').get(c.id)||null;
    return {service:deal?await service(deal.id):null,kind,seller:c.seller_id===u.id,canTrade,offers:await q('SELECT * FROM offers WHERE conversation_id=? ORDER BY id DESC LIMIT 50').all(c.id),deal};
  });
  route('POST','/api/conversations/:id/offers',async ctx=>await transaction(async ()=>{
    const u=requireUser(ctx),c=await getConversation(ctx.params.id,u),l=await available(c),amount=ctx.body.amount;
    if(c.buyer_id!==u.id)fail(403,'Цену предлагает покупатель');
    if(l.status!=='active')fail(409,'Товар уже забронирован');
    if(!Number.isSafeInteger(amount)||amount<0||amount>100000000000)fail(400,'Некорректная цена');
    await limit(`offer:${u.id}`,10,60000);
    await q("UPDATE offers SET status='superseded',updated_at=? WHERE conversation_id=? AND status='pending'").run(Date.now(),c.id);
    const id=Number((await q('INSERT INTO offers(conversation_id,amount,created_at,updated_at) VALUES(?,?,?,?)').run(c.id,amount,Date.now(),Date.now())).lastInsertRowid);
    await addMessage(c.id,u.id,`Предложена цена: ${amount} ₽`);return {id};
  }),{status:201});
  route('PATCH','/api/offers/:id',async ctx=>await transaction(async ()=>{
    const u=requireUser(ctx),offer=await q('SELECT * FROM offers WHERE id=?').get(ctx.params.id);
    if(!offer)fail(404,'Предложение не найдено');
    const c=await getConversation(offer.conversation_id,u);await available(c);
    if(c.seller_id!==u.id)fail(403,'Решение принимает продавец');
    if(!['accepted','rejected'].includes(ctx.body.status))fail(400,'Неверное решение');
    if(offer.status!=='pending')fail(409,'Предложение уже обработано');
    if(ctx.body.status==='accepted') {
      await reserve(c);
      await q("UPDATE offers SET status='superseded',updated_at=? WHERE status='pending' AND id!=? AND conversation_id IN (SELECT id FROM conversations WHERE listing_id=?)").run(Date.now(),offer.id,c.listing_id);
    }
    await q('UPDATE offers SET status=?,updated_at=? WHERE id=?').run(ctx.body.status,Date.now(),offer.id);
    await addMessage(c.id,u.id,`${ctx.body.status==='accepted'?'Принята':'Отклонена'} цена: ${offer.amount} ₽`);return {ok:true};
  }));
  route('POST','/api/conversations/:id/reserve',async ctx=>await transaction(async ()=>{
    const u=requireUser(ctx),c=await getConversation(ctx.params.id,u);
    if(c.seller_id!==u.id)fail(403,'Бронирует продавец');
    const deal=await reserve(c);await addMessage(c.id,u.id,'Товар забронирован для покупателя');return {deal};
  }));
  route('PATCH','/api/deals/:id',async ctx=>await transaction(async ()=>{
    const u=requireUser(ctx),d=await q('SELECT * FROM deals WHERE id=?').get(ctx.params.id);
    if(!d)fail(404,'Сделка не найдена');
    const c=await getConversation(d.conversation_id,u);
    if(d.status!=='reserved')fail(409,'Сделка уже закрыта');
    const info=await service(d.id);
    if(info.dispute&&!info.dispute.decision) fail(409,'Дождитесь решения по спору');
    if(ctx.body.action==='cancel') {
      if(info.shipment && !info.dispute?.decision) fail(409,'Для отмены после отправки сначала откройте спор');
      await q("UPDATE demo_holds SET status='refunded' WHERE deal=? AND status='held'").run(d.id);
      await q("UPDATE deals SET status='cancelled',updated_at=? WHERE id=?").run(Date.now(),d.id);
      await q("UPDATE listings SET status=CASE WHEN expires_at>? THEN 'active' ELSE 'archived' END,updated_at=? WHERE id=? AND status='reserved'").run(Date.now(),Date.now(),d.listing_id);
      // Cancellation must remain available even after blocking the other participant.
      await q("UPDATE offers SET status='cancelled',updated_at=? WHERE conversation_id=? AND status='accepted'").run(Date.now(),c.id);
      return {ok:true};
    }
    if(info.shipment&&!info.shipment.received) fail(409,'Покупатель должен подтвердить получение');
    if(ctx.body.action!=='confirm')fail(400,'Неверное действие');
    await available(c);
    const field=c.seller_id===u.id?'seller_confirmed':'buyer_confirmed';
    if(d[field])return {ok:true};
    await q(`UPDATE deals SET ${field}=1,updated_at=? WHERE id=?`).run(Date.now(),d.id);
    const current=await q('SELECT * FROM deals WHERE id=?').get(d.id);
    if(current.buyer_confirmed&&current.seller_confirmed) {
      await q("UPDATE demo_holds SET status='released' WHERE deal=? AND status='held'").run(d.id);
      await q("UPDATE deals SET status='completed' WHERE id=?").run(d.id);
      await q("UPDATE listings SET status='sold',updated_at=? WHERE id=?").run(Date.now(),d.listing_id);
    }
    await addMessage(c.id,u.id,current.buyer_confirmed&&current.seller_confirmed?'Сделка завершена обеими сторонами':'Подтверждено завершение сделки. Ожидаем второго участника.');return {ok:true};
  }));
  async function eligible(user,seller) {
    return await q("SELECT d.id,l.title FROM deals d JOIN conversations c ON c.id=d.conversation_id JOIN listings l ON l.id=d.listing_id WHERE d.status='completed' AND c.buyer_id=? AND c.seller_id=? ORDER BY d.id DESC").all(user,seller);
  }
  route('POST','/api/reviews/:id/reply',async ctx=>{
    const u=requireUser(ctx),r=await q('SELECT * FROM reviews WHERE id=? AND hidden=0').get(ctx.params.id);
    if(!r)fail(404,'Отзыв не найден');if(r.seller_id!==u.id)fail(403,'Ответить может продавец');
    const reply=str(ctx.body.text);if(!reply||reply.length>1000)fail(400,'Ответ: 1–1000 символов');
    await q('UPDATE reviews SET reply=? WHERE id=?').run(reply,r.id);return {ok:true};
  });
  route('POST','/api/reviews/:id/report',async ctx=>{
    const u=requireUser(ctx),r=await q('SELECT * FROM reviews WHERE id=? AND hidden=0').get(ctx.params.id);
    if(!r)fail(404,'Отзыв не найден');await limit(`report:${u.id}`,10,3600000);
    await q('INSERT INTO reports(author_id,review_id,reason,created_at) VALUES(?,?,?,?)').run(u.id,r.id,reason(ctx.body.reason),Date.now());return {ok:true};
  });
  route('PATCH','/api/admin/reviews/:id',async ctx=>{
    const u=admin(ctx);if(typeof ctx.body.hidden!=='boolean')fail(400,'Укажите действие');const note=reason(ctx.body.note);
    if(!(await q('UPDATE reviews SET hidden=? WHERE id=?').run(Number(ctx.body.hidden),ctx.params.id)).changes)fail(404,'Отзыв не найден');
    await audit(u,ctx.body.hidden?'hide-review':'restore-review',Number(ctx.params.id),note);return {ok:true};
  });
  async function moderate(u,id,decision,note) {
    if(!['approved','rejected'].includes(decision))fail(400,'Неверное решение');
    if(decision==='rejected')note=reason(note);else note=str(note).slice(0,1000);
    const l=await q("SELECT * FROM listings WHERE id=? AND status!='deleted'").get(id);if(!l)fail(404,'Объявление не найдено');
    await q('UPDATE listings SET moderation=?,moderation_note=?,expires_at=? WHERE id=?').run(decision,note,l.moderation!=='approved'&&decision==='approved'?Date.now()+listingDays*86400000:l.expires_at,id);
    await audit(u,decision,id,note);await notify(l.user_id,id,decision==='approved'?'Объявление одобрено':`Объявление отклонено: ${note}`,null);
    return id;
  }
  route('POST','/api/admin/listings/batch',async ctx=>await transaction(async ()=>{
    const u=admin(ctx),ids=ctx.body.ids;
    if(!Array.isArray(ids)||!ids.length||ids.length>50||ids.some(id=>!Number.isSafeInteger(id)||id<1))fail(400,'Выберите от 1 до 50 объявлений');
    const items=[];
    for(const id of new Set(ids)) items.push(await moderate(u,id,ctx.body.moderation,ctx.body.note));
    for(const id of items) await onPublish(id);return {ok:true,count:items.length};
  }));
  route('POST','/api/listings/:id/appeals',async ctx=>{
    const u=requireUser(ctx),l=await getOwnListing(ctx.params.id,u),text=reason(ctx.body.reason);
    if(l.moderation!=='rejected')fail(409,'Обжаловать можно отклонённое объявление');
    await limit(`appeal:${u.id}`,10,3600000);
    if(await q("SELECT 1 FROM appeals WHERE listing_id=? AND status='open'").get(l.id))fail(409,'Обжалование уже рассматривается');
    await q('INSERT INTO appeals(listing_id,user_id,reason,created_at) VALUES(?,?,?,?)').run(l.id,u.id,text,Date.now());return {ok:true};
  });
  route('GET','/api/appeals',async ctx=>({items:await q('SELECT * FROM appeals WHERE user_id=? ORDER BY id DESC LIMIT 100').all(requireUser(ctx).id)}));
  route('GET','/api/admin/appeals',async ctx=>{admin(ctx);const before=Number(ctx.query.get('before'))||Number.MAX_SAFE_INTEGER;return {items:await q("SELECT * FROM appeals WHERE status='open' AND id<? ORDER BY id DESC LIMIT 50").all(before)};});
  route('PATCH','/api/admin/appeals/:id',async ctx=>await transaction(async ()=>{
    const u=admin(ctx),a=await q("SELECT * FROM appeals WHERE id=? AND status='open'").get(ctx.params.id);if(!a)fail(409,'Обжалование уже закрыто или не найдено');
    if(!['accepted','rejected'].includes(ctx.body.status))fail(400,'Неверное решение');const response=reason(ctx.body.response);
    if(ctx.body.status==='accepted'){await moderate(u,a.listing_id,'approved',response);await onPublish(a.listing_id);}
    await q('UPDATE appeals SET status=?,response=? WHERE id=?').run(ctx.body.status,response,a.id);
    await audit(u,`appeal-${ctx.body.status}`,a.id,response);await notify(a.user_id,a.listing_id,`Ответ на обжалование: ${response}`,`appeal:${a.id}`);return {ok:true};
  }));
  const publicClause="l.status='active' AND l.moderation='approved' AND l.expires_at>? AND EXISTS(SELECT 1 FROM users u WHERE u.id=l.user_id AND u.blocked=0)";
  async function suggest(query) {
    const original=normalizeText(str(query.get('q'))).slice(0,100);if(original.length<2)return {items:[],correction:null};
    const filters=new URLSearchParams(query);filters.delete('q');const f=listingFilters(filters);
    const titles=(await q(`SELECT l.title FROM listings l WHERE ${publicClause} ${f.where.length?'AND '+f.where.join(' AND '):''} ORDER BY l.created_at DESC LIMIT 2000`).all(Date.now(),...f.args)).map(l=>l.title);
    const tokens=[...new Set(titles.flatMap(t=>normalizeText(t).match(/[\p{L}\p{N}]+/gu)||[]))].filter(w=>w.length<=40);
    const corrected=original.split(/\s+/).slice(0,8).map(word=>{
      if(word.length<4||word.length>40||tokens.includes(word))return word;
      const matches=tokens.filter(t=>Math.abs(t.length-word.length)<=2).map(t=>({t,d:editDistance(word,t)})).filter(v=>v.d<=(word.length>7?2:1)).sort((a,b)=>a.d-b.d||a.t.localeCompare(b.t));
      return matches.length && (matches.length===1||matches[0].d<matches[1].d)?matches[0].t:word;
    }).join(' ');
    const words=(corrected||original).split(/\s+/);
    return {items:[...new Set(titles.filter(t=>words.every(w=>normalizeText(t).includes(w))))].slice(0,8),correction:corrected!==original?corrected:null};
  }
  route('GET','/api/search/suggestions',async ctx=>await suggest(ctx.query));
  route('GET','/api/map',async ctx=>{
    const f=listingFilters(ctx.query),where=`${publicClause} AND l.latitude IS NOT NULL AND l.longitude IS NOT NULL ${f.where.length?'AND '+f.where.join(' AND '):''}`;
    const total=(await q(`SELECT COUNT(*) n FROM listings l WHERE ${where}`).get(Date.now(),...f.args)).n;
    const items=await Promise.all((await q(`SELECT l.* FROM listings l WHERE ${where} ORDER BY l.created_at DESC LIMIT 200`).all(Date.now(),...f.args)).map(serialize));
    return {items,total};
  });
  let onPublish=published;
  return {published,suggest,eligible,moderate,transaction,setPublisher:fn=>{onPublish=fn;}};
}
