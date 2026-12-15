const DAY = 86400000;
const dateInput = t => new Date(t).toISOString().slice(0,10);
const dateText = t => new Date(t).toLocaleDateString('ru-RU',{timeZone:'UTC'});
const dayStart = () => Math.floor(Date.now()/DAY)*DAY;
const emojis = ['👍','❤️','😂','🤝','👎'];

export function availabilityCalendar(holder, ranges, select) {
  const month = new Date(dayStart());
  month.setUTCDate(1);
  holder.innerHTML = `<div class="month-control">
    <button class="pill" type="button" aria-label="Предыдущий месяц">←</button>
    <strong aria-live="polite"></strong>
    <button class="pill" type="button" aria-label="Следующий месяц">→</button>
  </div><div class="month-days"></div><p class="hint">Занятые дни перечёркнуты. Даты включают день возврата.</p>`;
  const [prev,next]=holder.querySelectorAll('button');
  const grid=holder.querySelector('.month-days');
  function draw() {
    const now=dayStart(), limit=now+365*DAY;
    prev.disabled=month.getTime()<=now;
    next.disabled=Date.UTC(month.getUTCFullYear(),month.getUTCMonth()+1,1)>limit;
    holder.querySelector('strong').textContent=month.toLocaleDateString('ru-RU',{year:'numeric',month:'long',timeZone:'UTC'});
    grid.replaceChildren();
    for(const name of ['Пн','Вт','Ср','Чт','Пт','Сб','Вс']) {
      const label=document.createElement('span');
      label.textContent=name;
      grid.append(label);
    }
    for(let i=0;i<(month.getUTCDay()+6)%7;i++) grid.append(document.createElement('span'));
    const end=Date.UTC(month.getUTCFullYear(),month.getUTCMonth()+1,1);
    for(let stamp=month.getTime();stamp<end;stamp+=DAY) {
      const button=document.createElement('button');
      const busy=ranges.some(r=>stamp>=r.starts && stamp<=r.ends);
      button.type='button';
      button.textContent=new Date(stamp).getUTCDate();
      button.dataset.day=dateInput(stamp);
      button.disabled=busy || stamp<now || stamp>limit;
      button.classList.toggle('busy-day',busy);
      button.setAttribute('aria-label',dateText(stamp)+(busy?' занято':''));
      if(select) button.onclick=()=>select(stamp);
      else {button.tabIndex=-1; button.setAttribute('aria-disabled','true');}
      grid.append(button);
    }
  }
  prev.onclick=()=>{month.setUTCMonth(month.getUTCMonth()-1);draw();};
  next.onclick=()=>{month.setUTCMonth(month.getUTCMonth()+1);draw();};
  draw();
}

export function installChat({chat,view,api,esc,toast,formatPrice,bindForm,signal,refresh,messages}) {
  const root='/api/conversations/'+chat.id;
  const log=view.querySelector('#log'), send=view.querySelector('#send');
  const rental=chat.listing.kind==='rental';
  const tenant=rental && !chat.isOwner;
  const field=send.elements.text;
  const day=dayStart();
  view.querySelector('.chat-head a').insertAdjacentHTML('afterend','<div class="hint" id="presence"></div>');
  const presence=view.querySelector('#presence');
  log.insertAdjacentHTML('beforebegin',`<div class="chat-plans">
    <div id="agreements"></div>
    <details id="meeting"><summary>Предложить встречу</summary>
      <form><label class="field">Место встречи<input required name="place" maxlength="180" placeholder="Например, у входа в парк"></label>
      <label class="field">Дата и время на этом устройстве<input required name="at" type="datetime-local"></label>
      <button type="submit" class="btn">Отправить предложение</button></form>
    </details>
    ${rental?`<details id="rental"><summary>${tenant?'Запросить аренду':'Занятые даты'} · <span>${formatPrice(chat.listing.price)}</span> / сутки</summary>
      <div id="availability"></div>
      ${tenant?`<form><div class="two">
        <label class="field">Начало<input type="date" name="starts" min="${dateInput(day)}" max="${dateInput(day+365*DAY)}" required></label>
        <label class="field">Возврат<input type="date" name="ends" min="${dateInput(day)}" max="${dateInput(day+365*DAY)}" required></label>
      </div><output></output> <button type="submit" class="btn">Запросить даты</button></form>`:''}
    </details>`:''}
  </div>`);
  send.insertAdjacentHTML('beforebegin','<div id="reply-preview" class="notice" hidden><button type="button" class="pill">Отменить ответ</button><span></span></div>');
  const reply=view.querySelector('#reply-preview');
  const agreements=view.querySelector('#agreements');
  const meeting=view.querySelector('#meeting'), rent=view.querySelector('#rental');
  const rentForm=rent?.querySelector('form');
  let replyTo=null, lastPlans='', lastDates='', lastTyped=0, lastSent=0, typing=false;
  function pulse(active=!document.hidden && !signal.aborted) {
    const now=Date.now();
    typing=active && now-lastTyped<4500 && !!field.value.trim();
    lastSent=now;
    if(!chat.blocked) api(root+'/presence',{method:'PUT',body:{active,typing}}).catch(()=>{});
  }
  const timer=setInterval(()=>{
    if(!document.hidden && (Date.now()-lastSent>=8000 || (typing && Date.now()-lastTyped>=4500))) pulse();
  },1000);
  signal.addEventListener('abort',()=>{clearInterval(timer);pulse(false);},{once:true});
  document.addEventListener('visibilitychange',()=>pulse(),{signal});
  field.oninput=()=>{
    lastTyped=Date.now();
    if(!typing || !field.value.trim() || lastTyped-lastSent>=3000) pulse();
  };
  pulse();
  function clearReply() {replyTo=null;reply.hidden=true;}
  reply.querySelector('button').onclick=clearReply;
  function quote(m) {
    return m.reply?`<blockquote>${esc(m.reply.mine?'Вы':chat.other.name)} · ${esc(m.reply.text)}</blockquote>`:'';
  }
  function actions(m) {
    const marks=chat.marks.filter(mark=>mark.id===m.id);
    const selected=marks.find(r=>r.mine)?.emoji;
    const existing=marks.map(mark=>`<span title="${mark.mine?'Вы':esc(chat.other.name)}">${esc(mark.emoji)}</span>`).join('');
    return `<div class="msg-actions">${existing}${chat.blocked?'':`<button type="button" data-reply>Ответить</button><button type="button" data-open-reactions aria-label="Реакции">☺</button>
      <div hidden class="emoji-list">${emojis.map(e=>`<button type="button" data-emoji="${e}" aria-pressed="${selected===e}">${e}</button>`).join('')}</div>`}</div>`;
  }
  log.addEventListener('click',async e=>{
    const holder=e.target.closest('[data-message]');
    if(!holder || chat.blocked) return;
    const id=Number(holder.dataset.message);
    if(e.target.hasAttribute('data-reply')) {
      replyTo=id;
      const m=messages.get(id);
      reply.querySelector('span').textContent=(m.mine?'Вы':chat.other.name)+' · '+(m.text.slice(0,160)||'Вложение');
      reply.hidden=false;
      field.focus();
    } else if(e.target.hasAttribute('data-open-reactions')) {
      const box=holder.querySelector('.emoji-list');
      box.hidden=!box.hidden;
      if(!box.hidden) box.scrollIntoView({block:'nearest'});
    } else if(e.target.dataset.emoji) {
      const emoji=e.target.getAttribute('aria-pressed')==='true'?null:e.target.dataset.emoji;
      try {
        await api(root+'/reactions',{method:'PUT',body:{messageId:id,emoji}});
        await refresh();
      } catch(err) {toast(err.message);}
    }
  });
  async function propose(details,body) {
    await api(root+'/plans',{method:'POST',body});
    details.querySelector('form').reset();
    details.open=false;
    if(details===rent) estimate();
    await refresh();
  }
  bindForm(meeting.querySelector('form'),({place,at})=>propose(meeting,{kind:'meeting',place,starts:new Date(at).getTime()}));
  function select(stamp) {
    const {starts,ends}=rentForm.elements;
    if(!starts.value || ends.value || stamp<starts.valueAsNumber) {
      starts.valueAsNumber=stamp;
      ends.value='';
    } else ends.valueAsNumber=stamp;
    estimate();
  }
  function estimate() {
    const a=rentForm.elements.starts.valueAsNumber,b=rentForm.elements.ends.valueAsNumber;
    const conflict=chat.unavailable.some(r=>a<=r.ends && r.starts<=b);
    const invalid=!Number.isFinite(a+b)||b<a||conflict;
    rentForm.querySelector('output').textContent=conflict?'Даты заняты':b<a?'Проверьте даты':invalid?'':`${1+(b-a)/DAY} сут. · ${formatPrice((1+(b-a)/DAY)*chat.listing.price)}`;
    rentForm.querySelector('button').disabled=invalid;
  }
  if(rentForm) {
    rentForm.oninput=estimate;
    bindForm(rentForm,({starts,ends})=>propose(rent,{kind:'rental',expectedPrice:chat.listing.price,starts:Date.parse(starts),ends:Date.parse(ends)}));
  }
  agreements.onclick=async e=>{
    const b=e.target.closest('[data-plan]');
    if(!b) return;
    b.disabled=true;
    try {
      await api(root+'/plans/'+b.dataset.plan,{method:'PATCH',body:{status:b.dataset.status}});
      await refresh();
    } catch(err) {toast(err.message);}
    finally {b.disabled=false;}
  };
  function sync(data) {
    Object.assign(chat,{marks:data.marks,plans:data.plans,unavailable:data.unavailable,blocked:data.blocked,blockedByMe:data.blockedByMe});
    presence.textContent=data.typing?'Печатает…':data.online?'В сети':'';
    meeting.hidden=chat.blocked;
    if(rent) rent.hidden=chat.blocked;
    if(chat.blocked) clearReply();
    if(rental && data.listing.price!==chat.listing.price) {
      chat.listing.price=data.listing.price;
      rent.querySelector('summary span').textContent=formatPrice(chat.listing.price);
      if(tenant) {
        rentForm.reset();
        estimate();
        toast('Тариф изменился. Проверьте цену и выберите даты заново.');
      }
    }
    const dates=JSON.stringify(chat.unavailable);
    if(rental && dates!==lastDates) {
      lastDates=dates;
      availabilityCalendar(view.querySelector('#availability'),chat.unavailable,tenant?select:null);
      if(tenant) estimate();
    }
    const signature=JSON.stringify([chat.blocked,chat.plans]);
    if(signature===lastPlans) return;
    lastPlans=signature;
    agreements.innerHTML=chat.plans.map(p=>{
      const label=p.kind==='meeting' ? `Встреча · ${new Date(p.starts).toLocaleString('ru-RU')} · ${esc(p.place)}`
        : `Аренда · ${dateText(p.starts)} — ${dateText(p.ends)} · ${formatPrice(p.total)}`;
      const action=(status,name)=>`<button class="pill" data-plan="${p.id}" data-status="${status}">${name}</button>`;
      const accepted=p.status==='accepted';
      return `<div class="notice"><strong>${label}</strong><p>${accepted?'Согласовано':p.mine?'Ожидаем ответа':'Вам предложили'}</p>
        ${accepted||p.mine?action('cancelled','Отменить'):chat.blocked?'':action('accepted','Подтвердить')+action('rejected','Отклонить')}</div>`;
    }).join('');
  }
  sync(chat);
  return {sync,actions,quote,get replyTo(){return replyTo;},sent(){clearReply();lastTyped=0;pulse();}};
}
