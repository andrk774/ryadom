import {symbol} from './symbols.js';

// Motion is optional. Navigation, feedback and form submission never wait for it.
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const running = new Map();
reduced.addEventListener?.('change', () => {
  if (reduced.matches) for (const animation of running.values()) animation.cancel();
});

export function move(node, frames, duration = 220, delay = 0) {
  if (!node?.isConnected || !node.animate || reduced.matches) return;
  running.get(node)?.cancel();
  const animation = node.animate(frames, {
    duration, delay, fill: 'backwards', easing: 'cubic-bezier(.2,.8,.25,1)'
  });
  running.set(node, animation);
  animation.onfinish = animation.oncancel = () => {
    if (running.get(node) === animation) running.delete(node);
  };
}

export function revealResults(view) {
  if (reduced.matches) return;
  const cards = [...view.querySelectorAll('.grid > .card')].slice(0, 10);
  if (!cards.length) {
    move(view.querySelector('h1, .empty, .detail'), [{opacity:.35, translate:'0 6px'}, {opacity:1, translate:'0 0'}]);
    return;
  }
  cards.forEach((card, i) => move(card, [
    {opacity:.3, translate:'0 12px'}, {opacity:1, translate:'0 0'}
  ], 270, i * 24));
}

export function switchLayout(view, change) {
  if (reduced.matches) return change();
  const cards = [...view.querySelectorAll('.grid > .card')].slice(0, 20);
  const rects = cards.map(card => card.getBoundingClientRect());
  change();
  const next = cards.map(card => card.getBoundingClientRect());
  cards.forEach((card, i) => {
    const a = rects[i], b = next[i];
    if (!b.width || b.top >= innerHeight || b.bottom < 0) return;
    const x = Math.max(-60, Math.min(60, a.left - b.left));
    const y = Math.max(-48, Math.min(48, a.top - b.top));
    move(card, [{translate:x+'px '+y+'px', opacity:.45}, {translate:'0 0',opacity:1}], 280);
  });
}

export function swapPhoto(image, src, direction) {
  if (image.getAttribute('src') === src) return;
  image.src = src;
  if (!direction || reduced.matches || !image.decode) return;
  image.decode().then(() => {
    if (image.getAttribute('src') !== src) return;
    move(image, [{translate:Math.sign(direction)*14+'px 0', opacity:.4}, {translate:'0 0',opacity:1}]);
  }).catch(() => {}); // Switching again can interrupt decode.
}

// Cover the original label without changing its accessible name or the button's size.
function illustrate(button, effect, artwork) {
  button.querySelector('.action-art')?.remove();
  if (reduced.matches || !button.isConnected) return;
  const art = document.createElement('span');
  art.className = 'action-art ' + effect;
  art.setAttribute('aria-hidden','true');
  art.innerHTML = artwork;
  button.append(art);
  const cover = art.getAnimations?.()[0];
  const clean = () => art.remove();
  if (cover) cover.finished.then(clean, clean);
  else clean();
}

const check = `<svg class="action-check" viewBox="0 0 32 32">
  <circle cx="16" cy="16" r="14"/><path d="m9 16 5 5 9-10" pathLength="1"/>
</svg>`;

export function favoriteChanged(button, added, category) {
  const big = button.id === 'fav-big';
  button.toggleAttribute("data-confirmed", added);
  if (big && added) {
    illustrate(button, 'save-art', `
      <span class="cart">
        ${symbol(category)}
        <svg viewBox="0 0 36 32">
          <path d="M2 5h5l5 18h17l4-13H9"/><circle cx="14" cy="28" r="1.8"/><circle cx="27" cy="28" r="1.8"/>
          <path class="cart-heart" d="M21 21l-4.2-4.3C14 13 19 11 21 14c2-3 7-1 4.2 2.7Z"/>
        </svg>
      </span>${check}`);
    return;
  }
  move(button, [
    {scale:1}, {scale:big ? .97 : .82, offset:.24},
    {scale:added ? 1.22 : 1, offset:.55}, {scale:1}
  ], added ? 370 : 205);
}

// Only run once the file is ready. The glide illustrates the handoff to the
// browser, which doesn't report progress for saving local blobs or data URLs.
export function downloadReady(button) {
  illustrate(button, 'download-art', `
    <svg class="drop-arrow" viewBox="0 0 32 32">
      <circle cx="16" cy="16" r="14"/><path d="M16 8v14m-6-6 6 6 6-6"/>
    </svg>
    <span class="flight">
      <svg class="parachute" viewBox="0 0 32 32">
        <path d="M2 15l12 12m16-12L18 27M11 15l4 12m6-12-4 12"/>
        <path class="canopy" d="M2 15a14 14 0 1 1 28 0q-4-3-9 0-5-3-10 0-5-3-9 0Z"/>
        <path d="M11 15Q11 5 16 1q5 4 5 14"/><rect x="12" y="26" width="8" height="5" rx="1"/>
      </svg>
    </span>${check}`);
}

const notices = {
  general: ['Рядом', 'M12 22C9 19 4 14 4 9a8 8 0 1 1 16 0c0 5-5 10-8 13ZM9 9a3 3 0 1 0 6 0 3 3 0 1 0-6 0'],
  search: ['Поиск', 'M17 10A7 7 0 1 1 3 10a7 7 0 1 1 14 0Zm-2 5 6 6'],
  listing: ['Объявления', 'M3 4h9l10 10-8 8L3 11ZM7 8h1'],
  review: ['Отзывы', 'M12 2l3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1Z']
};

// Keep the latest toast in the live region. Older messages are visual only.
export function notify(el, message, kind = 'general') {
  const stack = el.parentElement;
  const positions = new Map();
  if (!el.hidden && stack?.classList.contains('toast-stack') && el.textContent !== message) {
    const old = el.cloneNode(true);
    for (const attr of ['id','role','aria-live']) old.removeAttribute(attr);
    old.classList.add('toast-history');
    old.setAttribute('aria-hidden', 'true');
    for (const card of stack.children) {
      positions.set(card === el ? old : card, card.getBoundingClientRect().top);
    }
    el.before(old);
    while (stack.childElementCount > 3) stack.firstElementChild.remove();
    setTimeout(() => old.remove(), 2600);
  }
  const [heading, path] = notices[kind];
  el.dataset.kind = kind;
  el.dataset.heading = heading;
  el.textContent = message;
  el.insertAdjacentHTML('afterbegin', `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${path}"/></svg>`);
  el.hidden = false;
  for (const [card, top] of positions) {
    if (!card.isConnected) continue;
    running.get(card)?.cancel();
    const dy = top - card.getBoundingClientRect().top;
    move(card, [{translate:'0 '+dy+'px'},{translate:'0 0'}], 360);
  }
  move(el, [
    {opacity:0,translate:'0 16px',scale:.88,filter:'blur(7px)'},
    {opacity:1,translate:'0 0',scale:1,filter:'blur(0px)'}
  ], 410);
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => { el.hidden = true; }, 3000);
}

export function revealMessages(log, previousNewest) {
  if (reduced.matches) return;
  const recent = [...log.querySelectorAll('[data-message]')].slice(-4)
    .filter(node => Number(node.dataset.message) > previousNewest);
  recent.forEach((node,i) => move(node, [
    {opacity:.3,translate:(node.classList.contains('mine') ? '9px' : '-9px')+' 5px'},
    {opacity:1,translate:'0 0'}
  ],210,i*34));
}
