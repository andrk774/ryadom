const password='<label class="field">Текущий пароль<input type="password" name="password" autocomplete="current-password" required></label>';
const button=label=>`<button class="btn btn-primary" type="submit">${label}</button>`;
const back='<a class="pill" href="#/settings">← Профиль</a>';
const status={verified:'Проверка пройдена',pending:'На рассмотрении',rejected:'Заявка отклонена'};
export function hub({api,view,esc,formatDate,state,requireLogin,toast,bindForm,render}) {
  const get=id=>view.querySelector('#'+id);
  const post=(path,body,method='POST')=>api('/api/'+path,{method,body});
  const submit=(id,fn)=>{if(get(id)) bindForm(get(id),fn);};
  async function update(path,body,method) {
    await post(path,body,method);
    toast('Готово');
    await render();
  }
  async function account(_,query,current) {
    if(!state.user) return requireLogin();
    const data=await api('/api/account');
    if(!current()) return;
    view.innerHTML=`<section class="hub">${back}<h1>Вход и защита</h1>
      <div class="hub-grid"><div><section class="panel"><h2>Двойная проверка</h2>
      <p class="tag">${data.factor?'Подключена':'Не подключена'}</p>
      <p>При входе потребуется одноразовый код из приложения для аутентификации.</p>
      <details><summary>${data.factor?'Отключить':'Настроить'}</summary>
      <form id="factor">${password}<div id="secret"></div>
      <label class="field" ${data.factor?'':'hidden'}>Код из приложения<input name="code" autocomplete="one-time-code"></label>
      ${button(data.factor?'Отключить проверку':'Получить QR-код')}</form></details></section>
      <section class="panel"><h2>Подтверждение профиля</h2>
      <p>${data.phone?'Телефон · •••• '+esc(data.phone):'Телефон не подтверждён'}</p>
      ${data.sms?`<details><summary>Подтвердить номер</summary><form id="phone">${password}
      <label class="field">Телефон<input name="phone" type="tel" required placeholder="+7…"></label>
      <label class="field" hidden>Код SMS<input name="code" inputmode="numeric"></label>${button('Запросить SMS')}</form></details>`:'<p class="hint">Отправка SMS пока не подключена.</p>'}
      <p>${status[data.identity]||'Личность не подтверждена'}</p><p>${esc(data.decision)}</p>
      ${['pending','verified'].includes(data.identity)?'':`<details><summary>Проверка личности</summary>
      <p>После проверки у оператора укажите выданный номер заявки. Не вводите паспортные данные.</p>
      <form id="identity"><label class="field">Номер проверки<input name="reference" required minlength="6" maxlength="50"></label>${button('Передать модератору')}</form></details>`}
      </section></div><div><section class="panel"><h2>Устройства</h2>
      ${data.devices.map(d=>`<div class="device"><strong>${esc(d.agent)}</strong><div class="hint">${d.started?esc(formatDate(d.started)):'Прежний вход'}</div>
        ${d.current?'<span class="tag">Это устройство</span>':`<button class="pill" data-revoke="${d.id}">Завершить сеанс</button>`}</div>`).join('')}</section>
      <section class="panel"><h2>Уведомления</h2><p>Новые входы видны в <a href="#/notifications">журнале уведомлений</a>.</p>
      ${state.meta.pushKey && 'PushManager' in window?'<button class="btn" id="push">Настроить push</button>':'<p class="hint">Push пока недоступны.</p>'}</section>
      ${data.google?`<section class="panel"><h2>Вход через Google</h2><p>При двойной проверке входите по паролю и коду.</p><form id="google">${password}${button(data.linked?'Отвязать Google':'Привязать Google')}</form></section>`:''}</div></div></section>`;
    submit('factor',async values=>{
      const result=await post('account/factor',values);
      if(result.disabled) return render();
      if(result.recovery) {
        get('factor').innerHTML=`<h3>Проверка включена</h3><p>Сохраните резервный код в безопасном месте. Он показывается один раз. При входе вместо кода приложения он отключит двойную проверку.</p><code>${esc(result.recovery)}</code><p><a href="#/settings">Я сохранил код</a></p>`;
        return;
      }
      get('secret').innerHTML=`<p>Отсканируйте в приложении и введите код.</p><img alt="QR-код настройки" src="${esc(result.image)}"><code>${esc(result.secret)}</code>`;
      reveal('factor');
    });
    function reveal(id) {
      const input=get(id).elements.code;
      input.parentNode.hidden=false;
      input.required=true;
      input.focus();
      get(id).querySelector('button').textContent='Подтвердить';
    }
    submit('phone',async values=>{
      const result=await post('account/phone',values);
      if(result.sent) {get('phone').elements.phone.readOnly=true;reveal('phone');} else render();
    });
    submit('identity',values=>update('account/identity',values));
    submit('google',async values=>{
      if(data.linked) return update('account/google',values,'DELETE');
      location.assign((await post('account/google',values)).url);
    });
    view.querySelectorAll('[data-revoke]').forEach(b=>b.onclick=()=>update('account/devices/'+b.dataset.revoke,{},'DELETE').catch(e=>toast(e.message)));
    if(get('push')) {
      const reg=await navigator.serviceWorker.ready;
      let sub=await reg.pushManager.getSubscription();
      if(!current()) return;
      const b=get('push');
      b.textContent=sub?'Отключить push':'Включить push';
      b.onclick=async()=>{
        b.disabled=true;
        try {
          if(sub) {
            await post('account/push',{subscription:sub,remove:true});
            await sub.unsubscribe();
          } else {
            sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:state.meta.pushKey});
            try {await post('account/push',{subscription:sub});} catch(e) {await sub.unsubscribe();throw e;}
          }
          render();
        } catch(err) {toast(err.message);b.disabled=false;}
      };
    }
  }
  async function business(_,query,current) {
    if(!state.user) return requireLogin();
    const [data,{items}]=await Promise.all([api('/api/business'),api('/api/me/listings')]);
    if(!current()) return;
    const invite=location.origin+'/#/register?invite='+data.invite;
    const active=items.filter(l=>l.status==='active'&&l.moderation==='approved'&&l.expiresAt>Date.now());
    const descriptions={bump:'Выше обычных объявлений в новой выдаче',vip:'В начале новой выдачи с отметкой VIP',highlight:'Цветная рамка в каталоге',local:'Приоритет при выборе вашего города и района',banner:'Место над подходящими результатами. Видно последнее размещение.',plus:'Скидка 20% на продвижение с округлением вверх',business:'Значок и выделенная обложка в профиле'};
    const cost=k=>data.plus&&!['business','plus'].includes(k)?Math.ceil(data.plans[k][1]*.8):data.plans[k][1];
    view.innerHTML=`<section class="hub"><a class="pill" href="#/me">← Мои объявления</a>
    <h1>Продвижение</h1><div class="hub-grid"><div><form id="place" class="panel">
    <h2>${data.credits} баллов</h2><p class="hint">Внутренние баллы. Без списания денег и автопродления.</p>
    <label class="field">Объявление<select name="item"><option value="">Выберите…</option>${active.map(l=>`<option value="${l.id}">${esc(l.title)}</option>`).join('')}</select></label>
    ${Object.entries(data.plans).map(([k,[label,,days]])=>`<label class="plan"><input type="radio" required name="kind" value="${k}"><span><strong>${label}</strong> · ${days} дн.<small>${descriptions[k]}</small></span><b>${cost(k)} б.</b></label>`).join('')}
    ${button('Подключить за баллы')}</form></div><div><form class="panel" id="redeem"><h2>Промокод</h2><label class="field">Код<input name="code" required minlength="4" maxlength="40"></label>${button('Активировать')}</form>
    <section class="panel"><h2>Приглашайте друзей</h2><p>По 10 баллов каждому после подтверждения почты и первой публикации друга. Бонус начисляется после выполнения обоих условий.</p>
    <input aria-label="Ссылка для приглашения" readonly value="${esc(invite)}"><button class="pill" id="copy-invite">Скопировать ссылку</button><p>Начислений · ${data.referrals}</p></section>
    <section class="panel"><h2>История</h2>${data.history.map(p=>`<p>${esc(data.plans[p.kind][0])} · −${p.cost} б. ${p.item?'№'+p.item:''}<br><small>До ${esc(formatDate(p.until))}</small></p>`).join('')||'Размещений пока нет'}</section></div></div></section>`;
    get('copy-invite').onclick=async()=>{try {await navigator.clipboard.writeText(invite);toast('Ссылка скопирована');} catch {view.querySelector('[readonly]').select();}};
    submit('redeem',values=>update('business/redeem',values));
    const form=get('place');
    form.onchange=()=>{
      const kind=form.elements.kind.value;
      form.elements.item.disabled=['plus','business'].includes(kind);
      form.elements.item.required=!form.elements.item.disabled;
      if(kind) form.querySelector('button').textContent='Списать '+cost(kind)+' б.';
    };
    submit('place',({kind,item})=>update('business/place',{kind,item:Number(item),cost:cost(kind)}));
  }
  async function desk(_,query,current) {
    if(!state.user) return requireLogin();
    const data=await api('/api/admin/desk');
    if(!current()) return;
    const note='<label class="field">Комментарий<textarea name="note" required minlength="5" maxlength="600"></textarea></label>';
    const group=(name,list,fn)=>`<section class="panel"><h2>${name} · ${list.length}</h2>${list.map(row=>`<form data-row="${row.id||row.item}" class="device">${fn(row)}</form>`).join('')||'<p class="hint">Очередь пуста</p>'}</section>`;
    view.innerHTML=`<section class="hub"><a class="pill" href="#/admin">← Модерация</a><h1>Рабочий стол</h1>
      <p class="notice">Пользователи · ${data.totals.users}　Активные объявления · ${data.totals.listings}　Сделки · ${data.totals.deals}</p>
      <div class="hub-grid"><div>${group('Споры',data.disputes,r=>`Сделка №${r.deal} · автор №${r.uid}<p>${esc(r.reason)}</p>${note}<input name="action" type="hidden" value="resolve">${button('Отправить решение')}`)}
      ${group('Проверки личности',data.checks,r=>`Профиль №${r.uid} · ${esc(r.reference)}<p>Сверьте номер с подтверждением внешнего оператора.</p>
      <select required name="action"><option value="">Решение…</option><option value="verified">Подтвердить</option><option value="rejected">Отклонить</option></select>${note}${button('Сохранить')}`)}</div>
      <div>${group('Сигналы',data.flags,r=>`<a href="#/listing/${r.item}">${esc(r.title)}</a><p>${esc(r.reason)}</p>${note}<input type="hidden" name="action" value="dismiss">${button('Закрыть сигнал')}`)}
      <section class="panel"><h2>Промокоды</h2><form id="voucher"><label class="field">Код<input required name="code" minlength="4" maxlength="40"></label>
      <div class="two"><label class="field">Баллы<input type="number" name="amount" required min="1" max="10000"></label>
      <label class="field">Число активаций<input type="number" name="uses" required min="1" max="10000"></label></div>${button('Выпустить код')}</form>
      ${data.vouchers.map(v=>`<p>${esc(v.code)} · ${v.amount} б. · осталось ${v.remaining}</p>`).join('')}</section></div></div></section>`;
    view.querySelectorAll('[data-row]').forEach(form=>bindForm(form,v=>update('admin/desk',{...v,id:Number(form.dataset.row)})));
    submit('voucher',v=>update('admin/desk',{action:'voucher',code:v.code,uses:Number(v.uses),amount:Number(v.amount)}));
  }
  return {account,business,desk};
}
