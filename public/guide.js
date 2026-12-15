export function smartQuery(input,meta) {
  let q=input.trim();
  const result={};
  function take(pattern,key) {
    q=q.replace(pattern,(_,value,k)=>{
      result[key]=Number(value.replace(/\s/g,''))*(k?1000:1);
      return ' ';
    });
  }
  take(/(?:^|\s)до\s+(\d+(?:\s\d{3})*)\s*(тыс\.?|к(?=\s|$))?\s*(?:руб(?:лей)?\.?|₽)?(?=\s|$)/iu,'max');
  take(/(?:^|\s)от\s+(\d+(?:\s\d{3})*)\s*(тыс\.?|к(?=\s|$))?\s*(?:руб(?:лей)?\.?|₽)?(?=\s|$)/iu,'min');
  for(const city of meta.cities) {
    const name=city.replace(/а$/,'е').replace(/ь$/,'и');
    const inflected=city==='Москва'?'Москве':city==='Санкт-Петербург'?'Санкт-Петербурге':name!==city?name:city+'е';
    const pattern=new RegExp('(?:^|\\s)в ('+city+'|'+inflected+')(?=\\s|$)','iu');
    if(pattern.test(q)) {result.city=city;q=q.replace(pattern,' ');break;}
  }
  for(const [pattern,key,value] of [[/(?:^|\s)даром(?=\s|$)/i,'max',0],[/(?:^|\s)в аренду(?=\s|$)/i,'format','rental'],[/(?:^|\s)за неделю(?=\s|$)/i,'days','7']]) {
    if(pattern.test(q)) {result[key]=value;q=q.replace(pattern,' ');}
  }
  return {...result,q:q.trim().replace(/\s+/g,' ')};
}

export function helpEditor({form,ctx,values,changed,existing}) {
  const {api,esc,toast}=ctx;
  const panel=document.createElement('details');
  panel.className='offer-options coach';
  panel.innerHTML=`<summary>Помощник по объявлению</summary>
    <p>Проверьте текст или оцените цену по похожим предложениям в категории. Изменения применяются только после вашего выбора.</p>
    <button type="button" class="btn" id="check-draft">Проверить на устройстве и сервере</button>
    ${ctx.state.meta.ai?'<label class="field">Вопрос помощнику<input name="question" maxlength="400"></label><button type="button" class="btn" id="ask-ai">Передать текст и первое фото модели</button>':''}
    <div role="status"></div>`;
  form.querySelector('.offer-options').after(panel);
  const out=panel.querySelector('[role=status]');
  async function check(cloud) {
    const input=values();
    out.textContent='Проверяем объявление…';
    const buttons=panel.querySelectorAll('button');
    buttons.forEach(b=>b.disabled=true);
    try {
      const data=await api('/api/assist',{method:'POST',body:{...input,id:existing?.id,cloud,question:form.elements.question?.value}});
      const name=ctx.state.meta.categories.find(c=>c.id===data.category)?.name;
      out.innerHTML=`<ul>${data.hints.map(s=>'<li>'+esc(s)+'</li>').join('')}</ul>
        <p>${data.median!=null?'Медиана в категории по городу · '+ctx.formatPrice(data.median)+' ('+data.n+' предложений)':'Для оценки нужны три предложения в городе той же категории и состояния.'}</p>
        <p><strong>${esc(data.title)}</strong></p><p class="desc">${esc(data.description)}</p>
        <p>${esc(name)} · ${esc(Object.values(data.attributes).join(' · '))}</p>
        <div class="browse-tools">${data.title||data.description?'<button class="pill" data-apply="text" type="button">Вставить текст</button>':''}
        ${name?'<button class="pill" data-apply="attrs" type="button">Применить категорию и поля</button>':''}</div>`;
      out.onclick=e=>{
        const mode=e.target.dataset.apply;
        if(!mode) return;
        if(mode==='text') {
          if(data.title) form.elements.title.value=data.title;
          if(data.description) form.elements.description.value=data.description;
        } else {
          if(form.elements.category.value!==data.category) {
            if(form.elements.category.value && !confirm('Сменить категорию и сбросить прежние характеристики?')) return;
            form.elements.category.value=data.category;
            form.elements.category.dispatchEvent(new Event('change'));
          }
          for(const [key,value] of Object.entries(data.attributes)) {
            const el=form.elements['attr_'+key];
            if(el && !el.value) el.value=value;
          }
        }
        changed();
        toast('Проверьте заполненные поля');
      };
    } catch(err) {out.textContent=err.message;}
    finally {buttons.forEach(b=>b.disabled=false);}
  }
  panel.querySelector('#check-draft').onclick=()=>check(false);
  panel.querySelector('#ask-ai')?.addEventListener('click',()=>check(true));
}

export function warning(m) {
  return !m.mine && /https?:\/\/|предоплат|код из смс|cvv|cvc|назовите пароль/i.test(m.text)?
    '<p class="notice">Не сообщайте коды и данные карты. Не оплачивайте покупки по ссылкам из чата.</p>':'';
}

export function serviceUI(holder,d,data,refresh,{api,esc,toast,bindForm}) {
  const {shipment,dispute,hold,demo}=data.service;
  if(!d||d.status==='cancelled'&&!hold) return;
  const locked=dispute&&!dispute.decision;
  const panel=document.createElement('section');
  const active=d.status==='reserved'&&!locked;
  const btn=(action,label)=>`<button type="button" class="pill" data-service="${action}">${label}</button>`;
  panel.innerHTML=`${shipment?`<p>${esc(shipment.carrier)} · ${esc(shipment.tracking)} · ${shipment.received?'Получено':active&&!data.seller?btn('received','Подтвердить получение'):'В пути'}</p>`:
    active && data.seller?`<details><summary>Добавить доставку</summary><form data-task="ship"><label class="field">Перевозчик<select name="carrier"><option>Почта России</option><option>СДЭК</option><option>Boxberry</option><option>Другая служба</option></select></label><label class="field">Трек-номер<input required name="tracking" minlength="5" maxlength="40"></label><button type="submit" class="btn">Отправить номер</button></form></details>`:''}
    ${dispute?`<div class="notice">Спор · ${esc(dispute.reason)}<p>${esc(dispute.decision||'До решения модератора сделка приостановлена')}</p></div>`:d.status==='cancelled'?'':`<details><summary>Открыть спор</summary><form data-task="dispute"><label class="field">Что произошло? Текст увидит второй участник.<textarea required name="reason" minlength="5" maxlength="600"></textarea></label><button class="btn" type="submit">Передать модератору</button></form></details>`}
    ${hold?`<p>Демо · ${esc(({held:'Удержано',released:'Передано',refunded:'Возвращено'})[hold.status])} ${hold.amount} ₽ · расчёт комиссии ${hold.fee} ₽. Деньги не списываются.</p>`:demo&&active&&!data.seller&&!d.buyer_confirmed&&!d.seller_confirmed?btn('hold','Проверить удержание · без денег'):''}`;
  if(shipment&&active&&!dispute) panel.insertAdjacentHTML('beforeend','<p class="hint">Для отмены после отправки откройте спор.</p>');
  holder.append(panel);
  holder.querySelectorAll('[data-deal]').forEach(b=>{if(locked||b.dataset.deal==='confirm'&&shipment&&!shipment.received)b.disabled=true;
    if(b.dataset.deal==='cancel' && shipment && !dispute?.decision) b.hidden=true;});
  async function send(action,values={}) {
    await api('/api/deals/'+d.id+'/service',{method:'POST',body:{action,...values}});
    await refresh();
  }
  panel.querySelectorAll('form').forEach(f=>bindForm(f,v=>send(f.dataset.task,v)));
  panel.querySelectorAll('[data-service]').forEach(b=>b.onclick=()=>send(b.dataset.service).catch(e=>toast(e.message)));
}
