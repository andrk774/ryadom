export function clip(url) {
  if(!/^\/uploads\/[a-f0-9]{32}\.(webm|ogg)$/.test(url)) return '';
  const tag=url.endsWith('.ogg')?'audio':'video';
  return `<${tag} class="clip" controls playsinline preload="metadata" src="${url}"></${tag}>`;
}
export function uploadClip(api,file,type,chat=true) {
  if(file.size>20*1024*1024) throw Error('Запись больше 20 МБ');
  return api('/api/uploads?clip='+type+(chat?'&scope=chat':''),{method:'POST',file});
}

export function recordControls(holder,signal,submit,toast) {
  if(!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return;
  holder.innerHTML='<button class="pill" data-type="audio">Записать голос</button><button class="pill" data-type="video">Записать видео</button><span role="status"></span>';
  let current,timeout;
  const status=holder.querySelector('span');
  function stop() {
    clearTimeout(timeout);
    if(current?.state==='recording') current.stop();
    current?.stream.getTracks().forEach(t=>t.stop());
  }
  signal.addEventListener('abort',stop,{once:true});
  document.addEventListener('visibilitychange',()=>{if(document.hidden) stop();},{signal});
  holder.onclick=async event=>{
    const button=event.target.closest('button');
    if(!button) return;
    if(current) return stop();
    const label=button.textContent,type=button.dataset.type;
    const buttons=[...holder.querySelectorAll('button')];
    buttons.forEach(b=>b.disabled=true);
    let stream;
    function reset() {
      clearTimeout(timeout);
      stream?.getTracks().forEach(t=>t.stop());
      current=null;
      button.textContent=label;
      status.textContent='';
      buttons.forEach(b=>b.disabled=false);
    }
    try {
      stream=await navigator.mediaDevices.getUserMedia({audio:true,video:type==='video'?{width:640,height:480}:false});
      if(signal.aborted || document.hidden || holder.hidden) return reset();
      const parts=[];
      current=new MediaRecorder(stream,{videoBitsPerSecond:850000});
      current.ondataavailable=e=>{if(e.data.size) parts.push(e.data);};
      current.onstop=()=>{
        const file=new Blob(parts,{type:current.mimeType});
        reset();
        if(!signal.aborted && !holder.hidden && file.size) submit(file,type);
      };
      current.start();
      status.textContent='Идёт запись · до 60 секунд';
      button.disabled=false;
      button.textContent='Остановить';
      timeout=setTimeout(stop,60000);
    } catch {
      reset();
      toast('Не удалось начать запись. Проверьте разрешения или выберите файл.');
    }
  };
  return stop;
}

// The optional browser model processes incoming English messages on this device.
export function translator(log,signal,toast) {
  if(!window.Translator) return ()=>{};
  const toggle=document.createElement('button');
  toggle.className='pill';
  toggle.textContent='Переводить с английского на русский';
  log.before(toggle);
  let engine;
  const cache=new Map();
  async function translate() {
    if(!engine) return;
    for(const el of log.querySelectorAll('.msg:not(.mine) .original')) {
      if(!engine || signal.aborted) break;
      const text=el.textContent;
      if(!/[a-z]/i.test(text) || el.nextElementSibling?.classList.contains('translated')) continue;
      try {
        if(!cache.has(text)) cache.set(text,engine.translate(text));
        const result=await cache.get(text);
        if(!engine || !el.isConnected || el.nextElementSibling?.classList.contains('translated')) continue;
        const p=document.createElement('p');
        p.className='translated';
        p.textContent='Перевод · '+result;
        el.after(p);
      } catch {
        cache.delete(text);
        if(engine) toast('Перевод недоступен');
        break;
      }
    }
  }
  function clear() {
    const previous=engine;
    engine=null;
    previous?.destroy();
    cache.clear();
    log.querySelectorAll('.translated').forEach(el=>el.remove());
  }
  signal.addEventListener('abort',clear,{once:true});
  toggle.onclick=async()=>{
    if(engine) {
      clear();
      toggle.textContent='Переводить с английского на русский';
      return;
    }
    toggle.disabled=true;
    try {
      engine=await window.Translator.create({sourceLanguage:'en',targetLanguage:'ru',signal});
      if(signal.aborted) return clear();
      toggle.textContent='Отключить перевод';
      translate();
    } catch { if(!signal.aborted) toast('В браузере недоступна языковая модель'); }
    finally {toggle.disabled=false;}
  };
  return translate;
}
