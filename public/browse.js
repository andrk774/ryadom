import {move, swapPhoto, switchLayout} from './motion.js';
const root = document.documentElement;
const prefs = {};
function get(key) {
  try { return localStorage.getItem('ry:' + key) ?? prefs[key]; } catch { return prefs[key]; }
}
function set(key, value) {
  prefs[key] = value;
  try { localStorage.setItem('ry:' + key, value); } catch { /* настройки до перезагрузки */ }
}
function change(key, value) {
  root.dataset[key] = value;
  set(key, value);
}
root.dataset.theme = get('theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
root.dataset.layout = get('layout') || 'tiles';
root.dataset.cats = get('cats') || 'yes';

export function installBrowse() {
  const theme = document.querySelector('#theme');
  const sync = () => {
    theme.textContent = root.dataset.theme === 'dark' ? '☀' : '☾';
    theme.setAttribute('aria-pressed', String(root.dataset.theme === 'dark'));
  };
  sync();
  theme.onclick = () => {
    change('theme', root.dataset.theme === 'dark' ? 'light' : 'dark');
    sync();
    move(theme, [{rotate:'-65deg',scale:.7}, {rotate:'0deg',scale:1}],300);
  };
  document.addEventListener('click', e => {
    const button = e.target.closest('[data-step]');
    if (!button) return;
    const box = button.closest('.card-media');
    const photos = JSON.parse(box.dataset.photos);
    const index = (Number(box.dataset.index) + Number(button.dataset.step) + photos.length) % photos.length;
    box.dataset.index = index;
    swapPhoto(box.querySelector('img'), photos[index], Number(button.dataset.step));
    box.querySelector('output').textContent = (index + 1) + ' / ' + photos.length;
  });
}

export function toolbar() {
  return `<div class="browse-tools catalog-tools"><nav class="quick-types" aria-label="Разделы объявлений">
    <a class="pill" href="#/?format=neighbors">Соседи</a>
    <a class="pill" href="#/?format=discount">Распродажи</a>
    <a class="pill" href="#/?format=urgent">Срочно</a>
    <a class="pill" href="#/?format=rental">Аренда</a>
    <a class="pill" href="#/?format=wanted">Ищу товар</a>
    <a class="pill" href="#/?max=0">Отдам бесплатно</a>
    <a class="pill" href="#/?days=1">За сутки</a></nav>
    <button class="pill" id="layout">${root.dataset.layout === 'list' ? '▦ Плитка' : '☰ Список'}</button>
    <button class="pill" id="customize">Вид главной</button>
    <button class="pill" id="guide" aria-label="Подсказки">?</button>
    </div><div id="custom" hidden class="notice">
      <label><input type="checkbox" id="show-cats" ${root.dataset.cats === 'yes' ? 'checked' : ''}> Категории</label>
      <label><input type="checkbox" id="show-tips" ${get('tips')==='on'||(get('tips')!=='off'&&innerWidth>680) ? 'checked' : ''}> Подсказки</label>
    </div><div id="tips" class="notice" ${get('tips')==='off'||(!get('tips')&&innerWidth<=680) ? 'hidden' : ''}>
    <button class="link-btn" id="dismiss">Скрыть</button><strong>Ищете поблизости?</strong>
    <span></span> <button class="link-btn" id="next-tip">Дальше →</button></div>`;
}

export function bindToolbar(view) {
  for(const link of view.querySelectorAll(".quick-types a")) if(link.hash===location.hash) link.setAttribute("aria-current","page");
  const el = id => view.querySelector('#' + id);
  el('layout').onclick = e => {
    switchLayout(view, () => change('layout', root.dataset.layout === 'list' ? 'tiles' : 'list'));
    e.target.textContent = root.dataset.layout === 'list' ? '▦ Плитка' : '☰ Список';
  };
  el('customize').onclick = () => { el('custom').hidden = !el('custom').hidden; };
  el('show-cats').onchange = e => change('cats', e.target.checked ? 'yes' : 'no');
  function tips(on) {
    el('tips').hidden = !on;
    el('show-tips').checked = on;
    set('tips', on ? 'on' : 'off');
  }
  el('guide').onclick = () => tips(true);
  el('dismiss').onclick = () => tips(false);
  el('show-tips').onchange = e => tips(e.target.checked);
  const steps = ['Укажите город и радиус в фильтрах.', 'Откройте карту, чтобы увидеть район продавца.', 'Сохраните поиск, чтобы получать уведомления.'];
  let i = 0;
  const draw = () => {
    el('tips').querySelector('span').textContent = steps[i];
    el('next-tip').textContent = i === steps.length - 1 ? 'Готово' : 'Дальше →';
  };
  el('next-tip').onclick = () => {
    if (++i === steps.length) { tips(false); i = 0; }
    draw();
  };
  draw();
}

export function bindGallery(view, photos) {
  const main = view.querySelector('#main-photo');
  if (!main) return;
  main.parentElement.onclick = () => {
    const modal = document.createElement('dialog');
    modal.className = 'lightbox';
    modal.setAttribute('aria-label','Просмотр фотографий');
    modal.innerHTML = `<div class="zoom-area"><img alt=""></div><div>
      <button class="btn" data-dir="-1" aria-label="Предыдущее фото">←</button>
      <output></output><button class="btn" data-dir="1" aria-label="Следующее фото">→</button>
      <button class="btn" id="zoom">2×</button><button class="btn" id="close-photo">Закрыть</button></div>`;
    view.append(modal);
    const image = modal.querySelector('img');
    image.alt = main.alt;
    let index = Math.max(0, photos.indexOf(main.getAttribute('src')));
    const zoom = modal.querySelector('#zoom');
    function show(step) {
      index = (index + step + photos.length) % photos.length;
      swapPhoto(image, photos[index], step);
      image.classList.remove('zoomed');
      zoom.textContent = '2×';
      modal.querySelector('output').textContent = (index + 1) + ' / ' + photos.length;
    }
    modal.querySelectorAll('[data-dir]').forEach(b => {
      b.hidden = photos.length < 2;
      b.onclick = () => show(Number(b.dataset.dir));
    });
    zoom.onclick = image.onclick = () => {
      zoom.textContent = image.classList.toggle('zoomed') ? '1×' : '2×';
    };
    modal.onkeydown = e => {
      if (e.key === 'ArrowLeft') show(-1);
      if (e.key === 'ArrowRight') show(1);
    };
    modal.querySelector('#close-photo').onclick = () => modal.close();
    modal.onclose = () => modal.remove();
    show(0);
    modal.showModal();
  };
}
