const monthLabel = new Intl.DateTimeFormat('ru-RU',{year:'numeric',month:'long'});
const timeLabel = new Intl.DateTimeFormat('ru-RU',{hour:'2-digit',minute:'2-digit'});

export function sellerCalendar(view, items) {
  const events = [];
  for (const item of items) {
    if (item.soldAt) events.push({item, at:item.soldAt, type:'Продажа'});
    if (item.publishAt) events.push({item, at:item.publishAt, type:'План публикации'});
    if (item.status==='active' && item.expiresAt) events.push({item, at:item.expiresAt, type:'Конец размещения'});
  }
  events.sort((a,b)=>a.at-b.at);
  const panel = document.createElement('section');
  panel.className = 'panel seller-calendar';
  panel.innerHTML = `<h2>Календарь продавца</h2>
    <p class="hint">Завершённые обеими сторонами сделки, план публикаций и сроки активных объявлений. Время на вашем устройстве.</p>
    <div class="month-control"><button class="pill" aria-label="Предыдущий месяц">←</button>
      <strong aria-live="polite"></strong><button class="pill" aria-label="Следующий месяц">→</button></div>
    <div class="month-days"></div><div class="event-list" aria-live="polite"></div>`;
  view.querySelector('#export-stats').after(panel);
  const today = new Date();
  const month = new Date(today.getFullYear(),today.getMonth(),1);
  const grid = panel.querySelector('.month-days');
  const list = panel.querySelector('.event-list');
  function draw(selected = null) {
    panel.querySelector('strong').textContent = monthLabel.format(month);
    grid.replaceChildren();
    for (const name of ['Пн','Вт','Ср','Чт','Пт','Сб','Вс']) {
      const label = document.createElement('span');
      label.textContent = name;
      grid.append(label);
    }
    const next = new Date(month.getFullYear(),month.getMonth()+1,1);
    const visible = events.filter(e=>e.at>=month.getTime() && e.at<next.getTime());
    const days = new Set(visible.map(e=>new Date(e.at).getDate()));
    for (let i=0;i<(month.getDay()+6)%7;i++) grid.append(document.createElement('span'));
    for (let d=1;d<=new Date(next-1).getDate();d++) {
      const button = document.createElement('button');
      button.textContent = String(d);
      button.disabled = !days.has(d);
      button.setAttribute('aria-pressed', String(d===selected));
      button.onclick = () => {
        draw(selected===d ? null : d);
        grid.querySelectorAll('button')[d-1].focus({preventScroll:true});
      };
      grid.append(button);
    }
    list.replaceChildren();
    if (!visible.length) list.textContent = 'Нет событий в этом месяце';
    for (const {at,type,item} of visible) {
      const day = new Date(at);
      if (selected && day.getDate()!==selected) continue;
      const link = document.createElement('a');
      link.href = '#/listing/'+item.id;
      link.textContent = `${day.getDate()} · ${timeLabel.format(day)} · ${type} — ${item.title}`;
      list.append(link);
    }
  }
  panel.querySelectorAll('.month-control button').forEach((button,i)=>{
    button.onclick = () => { month.setMonth(month.getMonth()+(i?1:-1)); draw(); };
  });
  draw();
}
