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

export function favoriteChanged(button, added) {
  const big = button.id === 'fav-big';
  button.toggleAttribute("data-confirmed", added);
  move(button, [
    {scale:1}, {scale:big ? .97 : .82, offset:.24},
    {scale:added ? (big ? 1.025 : 1.22) : 1, offset:.55}, {scale:1}
  ], added ? 370 : 205);
}

// Keep the latest toast in the live region. Older messages are visual only.
export function notify(el, message) {
  if (el.parentElement?.classList.contains("toast-stack") && !el.hidden && el.textContent !== message) {
    const old = document.createElement('div');
    old.className = 'toast toast-history';
    old.setAttribute('aria-hidden', 'true');
    old.textContent = el.textContent;
    el.before(old);
    while (el.parentElement.childElementCount > 3) el.parentElement.firstElementChild.remove();
    move(old, [{opacity:1,translate:'0 9px'},{opacity:.78,translate:'0 0'}]);
    setTimeout(() => old.remove(), 2100);
  }
  el.textContent = message;
  el.hidden = false;
  move(el, [{opacity:0,translate:'0 14px',scale:.96},{opacity:1,translate:'0 0',scale:1}],260);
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
