import crypto from 'node:crypto';
const DAY=86400000;
const plans={
  bump:['Поднять',5,1],vip:['VIP',25,7],highlight:['Выделить',10,7],
  plus:['Подписка Плюс',50,30],business:['Бизнес-витрина',75,30],
  banner:['Баннер',30,3],local:['В своём районе',8,7]
};
const random=()=>crypto.randomBytes(8).toString('hex');
export function business({db,q,route,requireUser,getOwnListing,getConversation,fail,market,config,limit}) {

  const demo=config.DEMO_SETTLEMENT==='1' && config.NODE_ENV!=='production';
  const admin=ctx=>{
    const u=requireUser(ctx);
    if(u.role!=='admin') fail(403,'Только для модератора');
    return u;
  };
  const title=(s,min=5,max=600)=>{
    if(typeof s!=='string'||s.trim().length<min||s.length>max) fail(400,'Проверьте текст');
    return s.trim();
  };
  async function add(id,amount) {
    await q('INSERT INTO balances(uid,credits,invite) VALUES(?,?,?) ON CONFLICT(uid) DO UPDATE SET credits=balances.credits+excluded.credits').run(id,amount,random());
  }
  async function refer(id,invite) {
    if(typeof invite!=='string') return;
    const sender=await q('SELECT uid FROM balances WHERE invite=?').get(invite);
    if(sender && sender.uid!==id) await q('INSERT INTO invitations(uid,inviter) VALUES(?,?) ON CONFLICT DO NOTHING').run(id,sender.uid);
  }
  async function reward(id) {
    if(!await q('SELECT 1 FROM invitations WHERE uid=? AND paid=0').get(id)) return;
    const r=await q('SELECT * FROM invitations JOIN users ON users.id=uid WHERE uid=? AND paid=0 AND email_verified=1 AND blocked=0').get(id);
    if(!r || !await q("SELECT 1 FROM listings WHERE user_id=? AND status='active' AND moderation='approved'").get(id)) return;
    if((await q('UPDATE invitations SET paid=1 WHERE uid=? AND paid=0').run(id)).changes) {
      await add(id,10);await add(r.inviter,10);
    }
  }
  const active=async (uid,kind)=>await q('SELECT 1 FROM placements WHERE uid=? AND kind=? AND until>?').get(uid,kind,Date.now());
  const flags=async id=>(await q('SELECT kind FROM placements WHERE item=? AND until>?').all(id,Date.now())).map(r=>r.kind);
  function order(query) {
    const district=query.get('district') && query.get('city');
    return `COALESCE((SELECT MAX(CASE kind WHEN 'vip' THEN 3 ${district?"WHEN 'local' THEN 2":''} WHEN 'bump' THEN 1 ELSE 0 END)
      FROM placements WHERE item=l.id AND until>${Date.now()}),0) DESC, `;
  }
  route('GET','/api/business',async ctx=>{
    const id=requireUser(ctx).id;
    await add(id,0);await reward(id);
    return {...await q('SELECT credits,invite FROM balances WHERE uid=?').get(id),plans,
      history:await q('SELECT * FROM placements WHERE uid=? ORDER BY id DESC LIMIT 50').all(id),
      plus:!!await active(id,'plus'), referrals:(await q('SELECT COUNT(*) n FROM invitations WHERE inviter=? AND paid=1').get(id)).n};
  });
  route('POST','/api/business/redeem',async ctx=>{
    const u=requireUser(ctx), code=title(ctx.body.code,4,40).toUpperCase();
    await limit('promo:'+u.id,12,3600000);
    return await market.transaction(async ()=>{
      const v=await q('SELECT * FROM vouchers WHERE code=? AND remaining>0').get(code);
      if(!v||!(await q('INSERT INTO redemptions VALUES(?,?) ON CONFLICT DO NOTHING').run(u.id,code)).changes) fail(409,'Промокод недоступен или уже использован');
      await q('UPDATE vouchers SET remaining=remaining-1 WHERE code=?').run(code);
      await add(u.id,v.amount);
      return {credited:v.amount};
    });
  });
  route('POST','/api/business/place',async ctx=>await market.transaction(async ()=>{
    const u=requireUser(ctx),{kind,item}=ctx.body;
    if(typeof kind!=='string'||!Object.hasOwn(plans,kind)) fail(400,'Выберите услугу');
    const global=['business','plus'].includes(kind);
    if(!global) {
      if(!Number.isSafeInteger(item)) fail(400,'Выберите объявление');
      const l=await getOwnListing(item,u);
      if(l.status!=='active'||l.moderation!=='approved'||l.expires_at<=Date.now()) fail(409,'Выберите активное объявление');
      if(kind==='local'&&!l.district) fail(400,'Укажите район в объявлении');
    }
    const id=global?null:item, now=Date.now();
    if(await q('SELECT 1 FROM placements WHERE uid=? AND item IS NOT DISTINCT FROM ? AND kind=? AND until>?').get(u.id,id,kind,now)) fail(409,'Услуга уже действует');
    const [,price,days]=plans[kind],cost=await active(u.id,'plus') && !global?Math.ceil(price*.8):price;
    if(ctx.body.cost!==cost) fail(409,'Обновите страницу и проверьте цену');
    if(!(await q('UPDATE balances SET credits=credits-? WHERE uid=? AND credits>=?').run(cost,u.id,cost)).changes) fail(409,'Недостаточно баллов');
    await q('INSERT INTO placements(uid,item,kind,cost,started,until) VALUES(?,?,?,?,?,?)').run(u.id,id,kind,cost,now,now+DAY*days);
    return {cost};
  }));
  async function participant(ctx) {
    const u=requireUser(ctx),d=await q('SELECT * FROM deals WHERE id=?').get(ctx.params.id);
    if(!d) fail(404,'Нет сделки');
    return {u,d,c:await getConversation(d.conversation_id,u)};
  }
  async function detail(id) {
    return {dispute:await q('SELECT reason,decision FROM disputes WHERE deal=?').get(id),
      shipment:await q('SELECT * FROM shipments WHERE deal=?').get(id),
      hold:await q('SELECT * FROM demo_holds WHERE deal=?').get(id),demo};
  }
  async function notify(id,text) {
    const c=await q('SELECT c.* FROM deals d JOIN conversations c ON d.conversation_id=c.id WHERE d.id=?').get(id);
    for(const uid of [c.buyer_id,c.seller_id]) await q("INSERT INTO notifications(user_id,kind,conversation_id,text,created_at) VALUES(?,'trade',?,?,?)").run(uid,c.id,text,Date.now());
  }
  route('POST','/api/deals/:id/service',async ctx=>await market.transaction(async ()=>{
    const {u,d,c}=await participant(ctx),{action}=ctx.body;
    const info=await detail(d.id),buyer=c.buyer_id===u.id;
    if(action==='dispute') {
      if(info.dispute||!['completed','reserved'].includes(d.status)) fail(409,'Невозможно открыть спор');
      await q('INSERT INTO disputes(deal,uid,reason,created) VALUES(?,?,?,?)').run(d.id,u.id,title(ctx.body.reason),Date.now());
      await notify(d.id,'Открыт спор по сделке №'+d.id);
      return {ok:true};
    }
    if(d.status!=='reserved'||(info.dispute&&!info.dispute.decision)) fail(409,'Операции по сделке приостановлены');
    if(action==='ship'&&!buyer&&!info.shipment) {
      const {carrier,tracking}=ctx.body;
      if(!['Почта России','СДЭК','Boxberry','Другая служба'].includes(carrier)||typeof tracking!=='string'||!/^[a-z0-9-]{5,40}$/i.test(tracking)) fail(400,'Проверьте перевозчика и трек-номер');
      await q('INSERT INTO shipments VALUES(?,?,?,NULL)').run(d.id,carrier,tracking);
      await notify(d.id,'Продавец добавил трек-номер');
    } else if(action==='received'&&buyer&&info.shipment&&!info.shipment.received) {
      await q('UPDATE shipments SET received=? WHERE deal=?').run(Date.now(),d.id);
      await notify(d.id,'Покупатель подтвердил получение');
    } else if(action==='hold'&&demo&&buyer&&!info.hold&&!d.seller_confirmed&&!d.buyer_confirmed) {
      const amount=(await q("SELECT amount FROM offers WHERE conversation_id=? AND status='accepted' ORDER BY id DESC LIMIT 1").get(c.id))?.amount ?? (await q('SELECT price FROM listings WHERE id=?').get(d.listing_id)).price;
      await q("INSERT INTO demo_holds VALUES(?,?,?,'held')").run(d.id,amount,Math.round(amount*.03));
    } else fail(409,'Действие недоступно');
    return {ok:true};
  }));
  route('GET','/api/admin/desk',async ctx=>{
    admin(ctx);
    return {disputes:await q('SELECT * FROM disputes WHERE decision IS NULL ORDER BY id LIMIT 100').all(),
      checks:await q("SELECT * FROM id_requests WHERE status='pending' ORDER BY id LIMIT 100").all(),
      flags:await q("SELECT r.*,l.title FROM review_queue r JOIN listings l ON l.id=r.item WHERE l.status!='deleted' ORDER BY created LIMIT 100").all(),
      vouchers:await q('SELECT * FROM vouchers ORDER BY code LIMIT 30').all(),
      totals:await q("SELECT (SELECT COUNT(*) FROM users) users,(SELECT count(*) FROM deals WHERE status='completed') deals,(SELECT count(*) FROM listings WHERE status='active' AND moderation='approved' AND expires_at>?) listings").get(Date.now())};
  });
  route('POST','/api/admin/desk',async ctx=>await market.transaction(async ()=>{
    const u=admin(ctx),{action,id}=ctx.body;
    let note='';
    if(action==='voucher') {
      const {amount,uses}=ctx.body,code=title(ctx.body.code,4,40).toUpperCase();
      if(!/^[A-Z0-9-]+$/.test(code)||![amount,uses].every(n=>Number.isInteger(n)&&n>0&&n<=10000)) fail(400,'Проверьте код, баллы и количество');
      if(!(await q('INSERT INTO vouchers VALUES(?,?,?) ON CONFLICT DO NOTHING').run(code,amount,uses)).changes) fail(409,'Код уже существует');
      note=code;
    } else {
      if(!Number.isSafeInteger(id)) fail(400,'Нет номера');
      note=title(ctx.body.note);
      if(action==='resolve') {
        const row=await q('SELECT * FROM disputes WHERE id=? AND decision IS NULL').get(id);
        if(!row) fail(409,'Спор закрыт');
        const c=await q('SELECT c.* FROM conversations c JOIN deals d ON c.id=d.conversation_id WHERE d.id=?').get(row.deal);
        if([c.buyer_id,c.seller_id].includes(u.id)) fail(403,'Передайте спор другому модератору');
        await q('UPDATE disputes SET decision=? WHERE id=?').run(note,id);
        await notify(row.deal,'Модератор ответил на спор №'+id);
      } else if(action==='verified'||action==='rejected') {
        const request=await q("SELECT * FROM id_requests WHERE id=? AND status='pending'").get(id);
        if(!request||request.uid===u.id) fail(409,'Нужна открытая заявка другого пользователя');
        await q('UPDATE id_requests SET status=?,note=? WHERE id=?').run(action,note,id);
        await q('UPDATE account_options SET identity_status=? WHERE uid=?').run(action,request.uid);
        await q("INSERT INTO notifications(user_id,kind,text,created_at) VALUES(?,'identity','Результат проверки профиля доступен в настройках',?)").run(request.uid,Date.now());
      } else if(action==='dismiss') await q('DELETE FROM review_queue WHERE item=?').run(id);
      else fail(400,'Неизвестное действие');
    }
    await q('INSERT INTO moderation_log(admin_id,action,target_id,note,created_at) VALUES(?,?,?,?,?)').run(u.id,action,id||0,note,Date.now());
    return {ok:true};
  }));
  return {refer,reward,active,flags,order,detail};
}
