const DAY = 86400000;
const reactions = ['👍','❤️','😂','🤝','👎'];
const today = () => Math.floor(Date.now()/DAY)*DAY;
const dayLabel = at => new Date(at).toISOString().slice(0,10).split('-').reverse().join('.');

export function installSocial({db,q,route,fail,requireUser,getConversation,operations,market,addMessage,limit}) {


  const pulses = new Map();
  const blocked = async c => await operations.isBlocked(c.buyer_id,c.seller_id) ||
    !!await q('SELECT 1 FROM users WHERE id IN (?,?) AND blocked=1').get(c.buyer_id,c.seller_id);
  async function participant(ctx,allowBlocked=false) {
    const user = requireUser(ctx);
    const c = await getConversation(ctx.params.id,user);
    if (!allowBlocked && await blocked(c)) fail(403,'Переписка заблокирована');
    return {user,c};
  }
  async function checkMessage(id,conv) {
    if (!Number.isSafeInteger(id) || !await q('SELECT 1 FROM messages WHERE id=? AND conversation_id=?').get(id,conv)) {
      fail(404,'Сообщение в этом диалоге не найдено');
    }
  }
  route('PUT','/api/conversations/:id/reactions',async ctx=>{
    const {user,c} = await participant(ctx);
    const {messageId,emoji} = ctx.body;
    await checkMessage(messageId,c.id);
    await limit('reaction:'+user.id,120,60000);
    if (emoji===null) await q('DELETE FROM message_reactions WHERE message_id=? AND user_id=?').run(messageId,user.id);
    else {
      if (!reactions.includes(emoji)) fail(400,'Выберите реакцию');
      await q(`INSERT INTO message_reactions VALUES (?,?,?) ON CONFLICT(message_id,user_id)
        DO UPDATE SET emoji=excluded.emoji`).run(messageId,user.id,emoji);
    }
    return {ok:true};
  });
  route('PUT','/api/conversations/:id/presence',async ctx=>{
    const {user,c} = await participant(ctx);
    const now = Date.now();
    const key = c.id+':'+user.id;
    for (const [k,p] of pulses) if (now-p.seen>15000) pulses.delete(k);
    if (ctx.body.active===false) pulses.delete(key);
    else pulses.set(key,{seen:now,typing:ctx.body.typing===true ? now : 0});
    return {ok:true};
  });

  async function availability(id) {
    return await q(`SELECT starts,ends FROM appointments WHERE listing_id=? AND kind='rental'
      AND status='accepted' AND ends>=? ORDER BY starts`).all(id,today());
  }
  async function free(id,start,end) {
    if ((await availability(id)).some(r=>r.starts<=end && r.ends>=start)) fail(409,'Эти даты уже заняты');
  }
  async function rentalListing(id) {
    const l=await q(`SELECT * FROM listings WHERE id=? AND status='active' AND moderation='approved'
      AND expires_at>? AND json_extract(attributes,'$.kind')='rental'`).get(id,Date.now());
    if(!l) fail(409,'Объявление об аренде недоступно');
    return l;
  }
  function summary(item) {
    return item.kind==='meeting' ? `Встреча · ${new Date(item.starts).toLocaleString('ru-RU',{timeZone:'UTC'})} UTC · ${item.place}`
      : `Аренда · ${dayLabel(item.starts)} — ${dayLabel(item.ends)} · ${item.total} ₽`;
  }
  route('POST','/api/conversations/:id/plans',async ctx=>await market.transaction(async ()=>{
    const {user,c} = await participant(ctx);
    const {kind,starts} = ctx.body;
    if (!Number.isSafeInteger(starts)) fail(400,'Проверьте дату');
    let ends=starts, total=0, place='';
    if(kind==='rental') {
      if(user.id!==c.buyer_id) fail(403,'Аренду запрашивает арендатор');
      const listing=await rentalListing(c.listing_id);
      if(ctx.body.expectedPrice!==undefined && ctx.body.expectedPrice!==listing.price)
        fail(409,'Тариф изменился. Проверьте цену и выберите даты заново');
      ends=ctx.body.ends;
      if(!Number.isSafeInteger(ends) || starts%DAY || ends%DAY || starts<today() || ends<starts || ends>today()+365*DAY)
        fail(400,'Выберите даты на ближайший год');
      await free(c.listing_id,starts,ends);
      total=listing.price*((ends-starts)/DAY+1);
    } else if(kind==='meeting') {
      place=typeof ctx.body.place==='string' ? ctx.body.place.trim() : '';
      if(starts<=Date.now() || starts>Date.now()+365*DAY || !place || place.length>180)
        fail(400,'Укажите место и время будущей встречи в пределах года');
    } else fail(400,'Неверный тип предложения');
    if(await q(`SELECT 1 FROM appointments WHERE conversation_id=? AND kind=? AND status='pending' AND starts>=?`)
      .get(c.id,kind,kind==='rental'?today():Date.now())) fail(409,'Сначала ответьте на текущее предложение или отмените его');
    const id=Number((await q(`INSERT INTO appointments(conversation_id,listing_id,author_id,kind,starts,ends,place,total)
      VALUES(?,?,?,?,?,?,?,?)`).run(c.id,c.listing_id,user.id,kind,starts,ends,place,total)).lastInsertRowid);
    await addMessage(c.id,user.id,'Предложение: '+summary({kind,starts,ends,place,total}));
    return {id,total};
  }),{status:201});
  route('PATCH','/api/conversations/:id/plans/:plan',async ctx=>await market.transaction(async ()=>{
    const {status} = ctx.body;
    const {user,c}=await participant(ctx,status==='cancelled');
    const item=await q('SELECT * FROM appointments WHERE id=? AND conversation_id=?').get(ctx.params.plan,c.id);
    if(!item) fail(404,'Предложение не найдено');
    const labels={accepted:'Согласовано',rejected:'Отклонено',cancelled:'Отменено'};
    if(typeof status!=='string' || !Object.hasOwn(labels,status)) fail(400,'Неизвестное решение');
    const mine=item.author_id===user.id;
    if(status==='cancelled' ? !mine && item.status!=='accepted' : mine) fail(403,'Решение принимает другой участник');
    if(item.status!=='pending' && !(item.status==='accepted' && status==='cancelled')) fail(409,'Предложение уже закрыто');
    if(status==='accepted') {
      if(item.starts<(item.kind==='rental'?today():Date.now())) fail(409,'Начало уже прошло');
      if(item.kind==='rental') {
        const l=await rentalListing(c.listing_id);
        if(l.price*((item.ends-item.starts)/DAY+1)!==item.total) fail(409,'Цена изменилась. Отклоните запрос и согласуйте новую цену');
        await free(c.listing_id,item.starts,item.ends);
      }
    }
    await q('UPDATE appointments SET status=? WHERE id=?').run(status,item.id);
    if(!await blocked(c)) await addMessage(c.id,user.id,labels[status]+': '+summary(item));
    return {ok:true};
  }));
  async function details(c,user,otherId,messages) {
    const disabled=await blocked(c);
    const pulse=disabled ? null : pulses.get(c.id+':'+otherId);
    const now=Date.now();
    const quotes=new Map();
    if(messages.length) {
      const placeholders=messages.map(()=>'?').join(',');
      for(const row of await q(`SELECT x.message_id,m.id,m.sender_id,m.text FROM message_quotes x
        JOIN messages m ON m.id=x.original_id WHERE m.conversation_id=? AND x.message_id IN (${placeholders})`)
        .all(c.id,...messages.map(m=>m.id))) {
        quotes.set(row.message_id,{id:row.id,mine:row.sender_id===user.id,text:row.text.slice(0,160)||'Вложение'});
      }
    }
    const marks=(await q(`SELECT r.message_id AS id,r.user_id AS author,r.emoji FROM message_reactions r
      JOIN messages m ON m.id=r.message_id WHERE m.conversation_id=?`).all(c.id))
      .map(r=>({id:r.id,mine:r.author===user.id,emoji:r.emoji}));
    const plans=(await q(`SELECT * FROM appointments WHERE conversation_id=? AND status IN ('pending','accepted')
      AND ((kind='rental' AND (CASE WHEN status='pending' THEN starts ELSE ends END)>=?) OR (kind='meeting' AND starts>=?)) ORDER BY starts`).all(c.id,today(),now))
      .map(p=>({...p,mine:p.author_id===user.id}));
    return {blocked:disabled,online:!!pulse && now-pulse.seen<15000,typing:!!pulse && now-pulse.typing<6500,marks,plans,quotes};
  }
  return {checkMessage,availability,details};
}
