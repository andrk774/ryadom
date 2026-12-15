// Never store marketplace responses or account data in the offline fallback.
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.mode !== 'navigate' || request.method !== 'GET' ||
      url.origin !== self.location.origin || url.pathname !== '/') return;
  event.respondWith(fetch(request).catch(() => new Response(
    '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Рядом</title><body style="font:18px system-ui;margin:12vw"><h1>Нет соединения</h1><p>Для просмотра объявлений нужен интернет.</p><a href="/">Повторить</a></body></html>',
    {headers:{'Content-Type':'text/html; charset=utf-8'}}
  )));
});

self.addEventListener('push',event=>{
  const data=event.data?.json() || {};
  event.waitUntil(self.registration.showNotification(data.title||'Рядом',{body:data.body,icon:'/icon-192.png',tag:'ryadom-updates'}));
});
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  event.waitUntil(self.clients.openWindow('/#/notifications'));
});
