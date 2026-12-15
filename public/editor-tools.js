export function templatePicker(form, userId, values, changed, toast) {
  const key = 'ry:' + userId + ':template';
  form.insertAdjacentHTML('beforebegin', `<div class="browse-tools">
    <button class="pill" id="save-template">Сохранить как шаблон</button>
    <button class="pill" id="apply-template">Применить шаблон</button>
    <button class="pill" id="delete-template">Удалить шаблон</button></div>`);
  document.querySelector('#save-template').onclick = () => {
    const {title,description,category,price,condition,attributes} = values();
    try {
      if (localStorage.getItem(key) && !confirm('Заменить шаблон в этом браузере?')) return;
      delete attributes.video;
      localStorage.setItem(key, JSON.stringify({title,description,category,price,condition,attributes}));
      toast('Шаблон сохранён без фото и местоположения');
    } catch { toast('Память браузера недоступна'); }
  };
  document.querySelector('#delete-template').onclick = () => {
    try { localStorage.removeItem(key); toast('Шаблон удалён'); }
    catch { toast('Память браузера недоступна'); }
  };
  document.querySelector('#apply-template').onclick = () => {
    let template;
    try { template = JSON.parse(localStorage.getItem(key)); }
    catch { return toast('Не удалось прочитать шаблон'); }
    if (!template) return toast('Сначала сохраните шаблон');
    if (!confirm('Заменить название, описание, цену, состояние и категорию с характеристиками?')) return;
    for (const key of ['title','description','category','price','condition']) form.elements[key].value = template[key];
    form.elements.category.dispatchEvent(new Event('change'));
    if (!form.elements.kind.disabled) {
      form.elements.kind.value=template.attributes.kind || 'sale';
      form.elements.kind.dispatchEvent(new Event('change'));
    }
    form.elements.store.value=template.attributes.store || '';
    form.elements.urgent.checked=!!template.attributes.urgent;
    form.elements.bundle.value = template.attributes.bundle || '';
    form.elements.exchange.value = template.attributes.exchange || '';
    form.querySelector('.offer-options').open = Boolean(template.attributes.bundle || template.attributes.exchange);
    for (const [key,value] of Object.entries(template.attributes)) {
      const input = form.elements['attr_'+key];
      if (input) input.value = value;
    }
    changed();
  };
}

// Remove only pixels connected to a uniform border. Interior details stay intact.
export function cutBackground(ctx,width,height) {
  const frame = ctx.getImageData(0,0,width,height);
  const pixels = frame.data;
  const [r,g,b] = pixels;
  const queue = new Uint32Array(width*height);
  let start = 0, end = 0;
  function mark(i) {
    const p = i*4;
    if (!pixels[p+3] || Math.abs(pixels[p]-r)+Math.abs(pixels[p+1]-g)+Math.abs(pixels[p+2]-b)>80) return;
    pixels[p+3] = 0;
    queue[end++] = i;
  }
  for (let x=0; x<width; x++) { mark(x); mark(width*(height-1)+x); }
  for (let y=0; y<height; y++) { mark(y*width); mark(y*width+width-1); }
  while (start < end) {
    const i = queue[start++];
    if (i >= width) mark(i-width);
    if (i+width < width*height) mark(i+width);
    if (i%width) mark(i-1);
    if (i%width < width-1) mark(i+1);
  }
  if (!end || end > width*height*.95) throw Error('Нужен контрастный предмет на однотонном фоне');
  ctx.putImageData(frame,0,0);
}
