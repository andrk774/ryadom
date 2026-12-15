import { routeFilter } from "./search-tools.js";
import {serviceUI} from "./guide.js";
export function createMarketUI(ctx) {
  const {api,esc,view,toast,render,bindForm,formatPrice,listingPrice,formatDate,requireLogin,buildHash}=ctx;
  const action = async (button, fn) => {button.disabled=true;try {await fn();}catch(e){toast(e.message);}finally{button.disabled=false;}};
  function followButton(holder,id,following) {
    const b=document.createElement('button');b.className='btn';b.type='button';b.id='follow-seller';
    const draw=()=>{b.textContent=following?'Отписаться от продавца':'Подписаться на продавца';b.setAttribute('aria-pressed',String(following));};draw();holder.append(b);
    b.addEventListener('click',()=>action(b,async()=>{
      if(!ctx.state.user)return requireLogin();
      await api(`/api/follows/${id}`,{method:following?'DELETE':'PUT'});following=!following;draw();
    }));
  }
  async function followsPage(_,__,current) {
    if(!ctx.state.user)return requireLogin();const data=await api('/api/follows');if(!current())return;
    view.innerHTML=`<h1>Избранные продавцы</h1><p>Новые одобренные объявления появятся в уведомлениях.</p>${data.items.map(u=>`<div class="panel"><a href="#/user/${u.id}">${esc(u.name)}</a> · ${esc(u.city)} <button class="btn" data-unfollow="${u.id}">Отписаться</button></div>`).join('')||'<p>Подпишитесь на продавца на странице его профиля.</p>'}`;
    view.querySelectorAll('[data-unfollow]').forEach(b=>b.onclick=()=>action(b,async()=>{await api(`/api/follows/${b.dataset.unfollow}`,{method:'DELETE'});render();}));
  }
  async function mountListing(l,seller,current) {
    if(l.latitude!==null&&l.longitude!==null) {
      const link=document.createElement('a');link.className='btn btn-block';link.href=`#/map?listing=${l.id}`;link.textContent='Приблизительное место на карте';view.querySelector('aside .panel').append(link);
    }
    if(ctx.state.user?.id===l.userId&&l.moderation==='rejected') {
      const b=document.createElement('button');b.className='btn';b.id='appeal-listing';b.textContent='Обжаловать отклонение';view.querySelector('aside .panel').append(b);
      b.onclick=()=>action(b,async()=>{const reason=prompt('Почему решение нужно пересмотреть? (5–1000 символов)');if(reason===null)return;await api(`/api/listings/${l.id}/appeals`,{method:'POST',body:{reason}});toast('Обжалование отправлено');});
    }
    if(ctx.state.user?.id!==seller.id) {
      const p=await api(`/api/users/${seller.id}`);if(!current())return;followButton(view.querySelector('aside .panel:last-child'),seller.id,p.following);
    }
  }
  function mountProfile(profile) {
    if(ctx.state.user?.id!==profile.user.id) followButton(view.querySelector('.panel'),profile.user.id,profile.following);
    view.querySelectorAll('[data-review-reply]').forEach(b=>b.onclick=()=>action(b,async()=>{const text=prompt('Ответ продавца (до 1000 символов):');if(text===null)return;await api(`/api/reviews/${b.dataset.reviewReply}/reply`,{method:'POST',body:{text}});render();}));
    view.querySelectorAll('[data-review-report]').forEach(b=>b.onclick=()=>action(b,async()=>{if(!ctx.state.user)return requireLogin();const reason=prompt('Причина жалобы на отзыв:');if(reason===null)return;await api(`/api/reviews/${b.dataset.reviewReport}/report`,{method:'POST',body:{reason}});toast('Жалоба отправлена');}));
  }
  function tradePanel(id,holder,current) {
    let last='';
    async function refresh() {
      const data=await api(`/api/conversations/${id}/trade`);if(!current()||!holder.isConnected)return;
      const signature=JSON.stringify(data);if(signature===last)return;last=signature;
      if (data.kind) { holder.hidden=true; return; }
      const d=data.deal, labels={pending:'Ожидает решения',accepted:'Принято',rejected:'Отклонено',superseded:'Заменено',cancelled:'Отменено'};
      holder.innerHTML=`<h2>Цена и сделка</h2>${!data.canTrade?'':!data.seller?'<form id="offer-form" class="row-actions"><label class="field">Ваша цена, ₽<input name="amount" type="number" min="0" max="100000000000" step="1" required></label><button class="btn" type="submit">Предложить цену</button></form>':'<button class="btn" id="reserve-trade">Забронировать для покупателя</button>'}
      ${data.offers.map(o=>`<div class="trade-offer">${formatPrice(o.amount)} · ${esc(labels[o.status]||o.status)}${data.canTrade&&data.seller&&o.status==='pending'?` <button class="btn btn-small" data-offer="${o.id}" data-decision="accepted">Принять</button> <button class="btn btn-small" data-offer="${o.id}" data-decision="rejected">Отклонить</button>`:''}</div>`).join('')}
      ${d?`<p class="notice">${d.status==='completed'?'Сделка завершена':d.status==='cancelled'?'Бронь отменена':'Забронировано'}. ${d.status==='reserved'?`Продавец: ${d.seller_confirmed?'подтвердил':'ожидаем'}, покупатель: ${d.buyer_confirmed?'подтвердил':'ожидаем'}.`:''}</p>${d.status==='reserved'?`<button class="btn" data-deal="confirm" ${d[data.seller?'seller_confirmed':'buyer_confirmed']?'disabled':''}>Подтвердить завершение сделки</button> <button class="btn" data-deal="cancel">Отменить бронь</button>`:d.status==='completed'&&!data.seller?'<p>Теперь можно оставить отзыв в профиле продавца.</p>':''}`:''}`;
      if(d) serviceUI(holder,d,data,refresh,ctx);
      const form=holder.querySelector('#offer-form');if(form)bindForm(form,async values=>{await api(`/api/conversations/${id}/offers`,{method:'POST',body:{amount:Number(values.amount)}});await refresh();});
      holder.querySelector('#reserve-trade')?.addEventListener('click',e=>action(e.currentTarget,async()=>{await api(`/api/conversations/${id}/reserve`,{method:'POST',body:{}});await refresh();}));
      holder.querySelectorAll('[data-offer]').forEach(b=>b.onclick=()=>action(b,async()=>{await api(`/api/offers/${b.dataset.offer}`,{method:'PATCH',body:{status:b.dataset.decision}});await refresh();}));
      holder.querySelectorAll('[data-deal]').forEach(b=>b.onclick=()=>action(b,async()=>{await api(`/api/deals/${d.id}`,{method:'PATCH',body:{action:b.dataset.deal}});await refresh();}));
    }
    return refresh;
  }
  async function appealsPage(_,__,current) {
    if(!ctx.state.user)return requireLogin();const data=await api('/api/appeals');if(!current())return;
    const labels={open:'На рассмотрении',accepted:'Удовлетворено',rejected:'Отклонено'};
    view.innerHTML=`<h1>Мои обжалования</h1>${data.items.map(a=>`<div class="panel"><a href="#/listing/${a.listing_id}">Объявление №${a.listing_id}</a><p>${esc(a.reason)}</p><strong>${labels[a.status]}</strong><p>${esc(a.response)}</p></div>`).join('')||'<p>Обжалований пока нет. Подать их можно на странице отклонённого объявления.</p>'}`;
  }
  async function mountAdmin(data,current) {
    const appeals=await api('/api/admin/appeals');if(!current())return;
    const controls=document.createElement('div');controls.className='panel';controls.innerHTML='<label class="field">Причина для выбранных объявлений<input id="batch-note" maxlength="1000"></label><div class="row-actions"><button class="btn" data-batch="approved">Одобрить выбранные</button><button class="btn" data-batch="rejected">Отклонить выбранные</button></div>';
    view.querySelector('h2').before(controls);
    view.querySelectorAll('.moderation-item').forEach(item=>{const b=item.querySelector('[data-moderate="approved"]');if(b){const label=document.createElement('label');label.innerHTML=`<input type="checkbox" class="moderation-select" value="${b.dataset.id}"> Выбрать объявление №${b.dataset.id}`;item.prepend(label);}});
    controls.querySelectorAll('[data-batch]').forEach(b=>b.onclick=()=>action(b,async()=>{const ids=[...view.querySelectorAll('.moderation-select:checked')].map(el=>Number(el.value));await api('/api/admin/listings/batch',{method:'POST',body:{ids,moderation:b.dataset.batch,note:controls.querySelector('input').value}});render();}));
    const panel=document.createElement('section');panel.innerHTML=`<h2>Обжалования</h2><div id="appeals-admin"></div>`;view.append(panel);
    const rows=panel.querySelector('#appeals-admin');
    function append(items) {
      rows.querySelector('#more-appeals')?.remove();
      rows.insertAdjacentHTML('beforeend',items.map(a=>`<div class="panel"><a href="#/listing/${a.listing_id}">Объявление №${a.listing_id}</a><p>${esc(a.reason)}</p><button class="btn" data-appeal="${a.id}" data-status="accepted">Удовлетворить</button> <button class="btn" data-appeal="${a.id}" data-status="rejected">Отклонить обжалование</button></div>`).join(''));
      if(items.length===50){const b=document.createElement('button');b.className='btn';b.id='more-appeals';b.textContent='Ещё обжалования';rows.append(b);b.onclick=()=>action(b,async()=>{const next=await api(`/api/admin/appeals?before=${items.at(-1).id}`);if(current())append(next.items);});}
    }
    append(appeals.items);if(!appeals.items.length)rows.textContent='Открытых обжалований нет.';
    rows.addEventListener('click',e=>{const b=e.target.closest('[data-appeal]');if(b)action(b,async()=>{const response=prompt('Обоснование решения (5–1000 символов):');if(response===null)return;await api(`/api/admin/appeals/${b.dataset.appeal}`,{method:'PATCH',body:{status:b.dataset.status,response}});render();});});
    view.querySelectorAll('[data-hide-review]').forEach(b=>b.onclick=()=>action(b,async()=>{const note=prompt('Причина скрытия отзыва:');if(note===null)return;await api(`/api/admin/reviews/${b.dataset.hideReview}`,{method:'PATCH',body:{hidden:true,note}});render();}));
    view.querySelectorAll('[data-restore-review]').forEach(b=>b.onclick=()=>action(b,async()=>{const note=prompt('Причина восстановления отзыва:');if(note===null)return;await api(`/api/admin/reviews/${b.dataset.restoreReview}`,{method:'PATCH',body:{hidden:false,note}});render();}));
  }
  async function mapPage(_,query,current) {
    let data;
    if(query.get('listing')) {const response=await api(`/api/listings/${encodeURIComponent(query.get('listing'))}`);data={items:[response.listing].filter(l=>l.latitude!==null&&l.longitude!==null),total:1};}
    else data=await api('/api/map?'+query);
    if(!current())return;
    view.innerHTML=`<h1>Объявления на карте</h1><p>Показано ${data.items.length} из ${data.total}. Координаты округлены до 0,01° — это приблизительное место, не точный адрес.</p><p><a class="btn" href="${esc(buildHash(Object.fromEntries([...query].filter(([k])=>k!=='listing'))))}">К списку</a></p>${data.items.length?'<div id="market-map" aria-label="Карта объявлений"></div><p id="map-error" role="status"></p>':'<p>Нет объявлений с координатами. Попробуйте другие фильтры.</p>'}<div class="map-results">${data.items.map(l=>`<a class="row-item" href="#/listing/${l.id}">${esc(l.title)} · ${listingPrice(l)} · ${esc(l.city)}</a>`).join('')}</div>`;
    if(!data.items.length)return;
    const L=window.L,map=L.map('market-map',{maxZoom:14}).setView([55.75,37.61],10);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'}).on('tileerror',()=>{if(current())view.querySelector('#map-error').textContent='Подложка карты недоступна. Список объявлений доступен ниже.';}).addTo(map);
    const points=[], markers=[];
    for(const l of data.items){const point=[l.latitude,l.longitude];points.push(point);markers.push(L.circle(point,{radius:800,color:'#176b57',fillOpacity:.2}).addTo(map).bindPopup(`<a href="#/listing/${l.id}">${esc(l.title)}</a><br>${listingPrice(l)}<br>Приблизительное расположение`));}
    if (!query.get("listing")) routeFilter(view,map,markers);
    map.fitBounds(L.latLngBounds(points),{padding:[30,30],maxZoom:12});ctx.getSignal().addEventListener('abort',()=>map.remove(),{once:true});
  }
  return {followsPage,appealsPage,mapPage,mountListing,mountProfile,tradePanel,mountAdmin};
}

export function installSearchSuggestions(api) {
  const input=document.querySelector('#search [name=q]'),list=document.createElement('datalist');list.id='search-suggestions';input.setAttribute('list',list.id);input.after(list);
  let timer,revision=0;
  input.addEventListener('input',()=>{clearTimeout(timer);const version=++revision;list.replaceChildren();if(input.value.trim().length<2)return;timer=setTimeout(async()=>{
    try {const hash=location.hash.split('?')[1]||'',query=new URLSearchParams(hash);query.set('q',input.value.trim());const data=await api('/api/search/suggestions?'+query);if(version!==revision)return;
      for(const value of [...new Set([data.correction,...data.items].filter(Boolean))]){const option=document.createElement('option');option.value=value;list.append(option);}
    } catch { /* Search still works when suggestions are unavailable. */ }
  },250);});
}
