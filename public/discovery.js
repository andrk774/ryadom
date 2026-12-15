import {kindName} from './community.js';
export function discovery({ state, view, api, esc, listingPrice, gridHtml, toast, buildHash }) {
  const key = name => 'ry:' + (state.user?.id ?? 'guest') + ':' + name;
  function read(name) {
    try {
      const list = JSON.parse(localStorage.getItem(key(name)));
      if (!Array.isArray(list)) return [];
      return list.filter(v => name === 'queries' ? typeof v === 'string' : Number.isSafeInteger(v));
    } catch { return []; }
  }
  function write(name, values) {
    try { localStorage.setItem(key(name), JSON.stringify(values)); }
    catch { toast('Не удалось сохранить данные в браузере'); }
  }
  function remember(name, value) {
    if (value) write(name, [value, ...read(name).filter(v => v !== value)].slice(0, name === 'queries' ? 8 : 24));
  }
  function controls() {
    return `<details class="shelf"><summary>Мои подборки</summary><div class="browse-tools">
      <a class="pill" href="#/history">Просмотренные</a>
      <a class="pill" href="#/picks">Для вас</a>
      <a class="pill" href="#/compare">Сравнить</a>
      <a class="pill" href="#/popular">Популярное по городам</a>
      <button class="pill" id="clear-history">Очистить историю</button></div>
      <div id="recent">${read('queries').map(s => `<a class="pill" href="${esc(buildHash({q:s}))}">${esc(s)}</a>`).join(' ')}</div></details>`;
  }
  function bind() {
    view.querySelector('#clear-history').onclick = () => {
      write('queries', []);
      write('history', []);
      view.querySelector('#recent').replaceChildren();
      toast('История очищена');
    };
  }
  function compareButton(id) {
    return `<button class="compare-toggle" data-compare="${id}" aria-pressed="${read('compare').includes(id)}">${read('compare').includes(id) ? 'В сравнении ✓' : 'Сравнить'}</button>`;
  }
  view.addEventListener('click', e => {
    const b = e.target.closest('[data-compare]');
    if (!b) return;
    const id = Number(b.dataset.compare);
    const ids = read('compare');
    if (!ids.includes(id) && ids.length >= 4) return toast('Можно сравнить до четырёх объявлений');
    write('compare', ids.includes(id) ? ids.filter(n => n !== id) : [...ids,id]);
    b.outerHTML = compareButton(id);
  });
  function table(items) {
    const fields = [...new Set(items.flatMap(l => Object.keys(l.attributes)))];
    const rows = [['Цена', listingPrice], ['Город', l => l.city],
      ['Состояние', l => state.meta.conditions.find(c => c.id === l.condition)?.name],
      ...(fields.includes('kind') ? [['Тип объявления', l => kindName(l.attributes.kind)]] : []),
      ...fields.filter(f => !['kind','video','urgent'].includes(f)).map(f => [({store:'Магазин',bundle:'В комплекте',exchange:'Обмен'})[f] || Object.values(state.meta.fields).flat().find(a=>a.id===f)?.name || f, l => l.attributes[f]])];
    return `<div class="scroll-table"><table><thead><tr><th>Параметр</th>${items.map(l => `<th><a href="#/listing/${l.id}">${esc(l.title)}</a></th>`).join('')}</tr></thead>
    <tbody>${rows.map(([label,get]) => `<tr><th>${esc(label)}</th>${items.map(l => `<td>${esc(get(l) ?? '—')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  }
  async function page([mode], query, current) {
    const names = {history:'Просмотренные',compare:'Сравнение',picks:'Для вас',popular:'Популярное по городам'};
    const params = new URLSearchParams({mode});
    const city = query.get('city') || state.user?.city || state.meta.cities[0];
    if (mode === 'popular') params.set('city',city);
    else params.set('ids',read(mode === 'compare' ? 'compare' : 'history').join(','));
    const {items} = await api('/api/selection?' + params);
    if (!current()) return;
    view.innerHTML = `<a href="#/">← На главную</a><h1>${names[mode]}</h1>
      ${mode === 'popular' ? `<label class="field">Город<select id="choose-city">${state.meta.cities.map(c => `<option ${c === city ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>` : ''}
      ${mode === 'compare' ? '<button class="btn" id="clear-compare">Очистить сравнение</button>' : ''}
      ${items.length ? mode === 'compare' ? table(items) : gridHtml(items) : '<p>Пока нет доступных объявлений.</p>'}`;
    if (mode === 'popular') view.querySelector('#choose-city').onchange = e => {
      location.hash = '#/popular?city=' + encodeURIComponent(e.target.value);
    };
    if (mode === 'compare') view.querySelector('#clear-compare').onclick = () => {
      write('compare', []); location.hash = '#/';
    };
  }
  return {page, controls, bind, compareButton, remember};
}
