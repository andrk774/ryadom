// Compare low-resolution colour samples locally. The reference photo stays on the device.
function sample(image) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 12;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image,0,0,12,12);
  return ctx.getImageData(0,0,12,12).data;
}

export function searchTools(view, form, toast, signal) {
  const shelf = view.querySelector('.shelf');
  shelf.insertAdjacentHTML('beforebegin', `<details class="shelf"><summary>Фото и голос</summary>
    <p class="hint">Сравним цвета и расположение деталей на первых фотографиях этой страницы. Ваш снимок останется на устройстве.</p>
    <label class="field">Выбрать фото<input type="file" id="find-photo" accept="image/jpeg,image/png,image/webp"></label>
    <output id="matches"></output>
    <button type="button" id="voice" class="pill">Голосовой ввод</button>
    <span class="hint">Распознавание зависит от браузера и может использовать его облачный сервис.</span>
    </details>`);
  const output = view.querySelector('#matches');
  const file = view.querySelector('#find-photo');
  const grid = view.querySelector('.grid');
  const original = [...(grid?.children || [])];
  file.onchange = async () => {
    const source = file.files[0];
    if (!source) return;
    if (source.size > 10*1024*1024) return toast('Выберите изображение до 10 МБ');
    file.disabled = true;
    try {
      const bitmap = await createImageBitmap(source);
      const target = sample(bitmap);
      bitmap.close();
      const scores = await Promise.all(original.map(async card => {
        const img = card.querySelector('.card-media img');
        if (!img) return Infinity;
        try {
          const first = new Image();
          first.src = JSON.parse(img.closest('.card-media').dataset.photos)[0];
          await first.decode();
          return sample(first).reduce((total,value,i) => total + Math.abs(value-target[i]),0);
        } catch { return Infinity; }
      }));
      if (signal.aborted) return;
      const order = original.map((card,i) => ({card,score:scores[i]})).sort((a,b) => a.score-b.score);
      const count = scores.filter(Number.isFinite).length;
      if (!count) { output.textContent = 'На странице нет доступных фото. '; return; }
      grid.replaceChildren(...order.map(o => o.card));
      output.innerHTML = `Ближайшие по цвету в начале списка. Сравнено фото: ${count}. <button class="pill">Сбросить</button>`;
      output.querySelector('button').onclick = () => {
        grid.replaceChildren(...original);
        output.replaceChildren();
        file.value = '';
      };
    } catch { toast('Не удалось прочитать фото'); }
    finally { file.disabled = false; }
  };
  const voice = view.querySelector('#voice');
  voice.onclick = () => {
    const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Speech) return toast('Голосовой ввод не поддерживается этим браузером');
    const mic = new Speech();
    mic.lang = 'ru-RU';
    const stop = () => mic.abort();
    signal.addEventListener('abort', stop, {once:true});
    mic.onresult = e => {
      if (signal.aborted) return;
      form.q.value = e.results[0][0].transcript;
      form.requestSubmit();
    };
    mic.onerror = () => { if (!signal.aborted) toast('Проверьте разрешение микрофона и доступность распознавания'); };
    mic.onend = () => {
      signal.removeEventListener('abort',stop);
      voice.disabled = false;
      voice.textContent = 'Голосовой ввод';
    };
    try {
      mic.start();
      voice.disabled = true;
      voice.textContent = 'Слушаю…';
    } catch { mic.onend(); mic.onerror(); }
  };
}

export function routeFilter(view, map, markers) {
  const L = window.L;
  view.querySelector('#market-map').insertAdjacentHTML('beforebegin', `<div class="browse-tools">
    <button class="pill" id="draw-route">Вдоль маршрута</button>
    <label>В пределах <select id="corridor"><option>1</option><option selected>3</option><option>10</option></select> км</label>
    <button class="pill" id="reset-route">Сбросить маршрут</button>
    <output id="route-status"></output></div>`);
  const status = view.querySelector('#route-status');
  const button = view.querySelector('#draw-route');
  const width = view.querySelector('#corridor');
  const links = view.querySelectorAll('.map-results a');
  const path = L.polyline([], {color:'#4354d4',interactive:false}).addTo(map);
  let drawing = false;
  const points = [];
  function update() {
    path.setLatLngs(points);
    let count = 0;
    markers.forEach((marker,i) => {
      const p = marker.getLatLng();
      const near = points.length < 2 || points.slice(1).some((end,j) => {
        const closest = L.LineUtil.closestPointOnSegment(map.project(p),map.project(points[j]),map.project(end));
        return p.distanceTo(map.unproject(closest)) <= Number(width.value)*1000;
      });
      links[i].hidden = !near;
      if (near) { marker.addTo(map); count++; }
      else marker.remove();
    });
    status.textContent = points.length < 2 && drawing ? 'Отметьте на карте хотя бы две точки.' : `Вдоль линии: ${count} из ${markers.length} на карте`;
  }
  button.onclick = () => {
    drawing = !drawing;
    button.textContent = drawing ? 'Завершить' : 'Вдоль маршрута';
    update();
  };
  let start;
  map.on('click', e => {
    if (!drawing) return;
    points.push(e.latlng);
    if (!start) start = L.circleMarker(e.latlng,{interactive:false,radius:5}).addTo(map);
    update();
  });
  width.onchange = update;
  view.querySelector('#reset-route').onclick = () => {
    points.length = 0;
    start?.remove();
    start = null;
    drawing = false;
    button.textContent = 'Вдоль маршрута';
    update();
    status.textContent = '';
  };
}
