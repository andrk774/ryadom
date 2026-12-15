import * as webpush from 'web-push';
const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export function channels({db,q,route,requireUser,fail,config,baseUrl,limit}) {

  const publicKey=config.VAPID_PUBLIC_KEY && config.VAPID_PRIVATE_KEY && config.VAPID_SUBJECT?config.VAPID_PUBLIC_KEY:null;
  route('POST','/api/account/push',async ctx=>{
    const uid=requireUser(ctx).id,{subscription,remove}=ctx.body;
    await limit('push:'+uid,20,3600000);
    if(!publicKey) fail(503,'Уведомления не подключены');
    let url;
    try {url=new URL(subscription.endpoint);} catch {fail(400,'Проверьте подписку');}
    if(url.protocol!=='https:' || url.port || url.username || url.password ||
       !/^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*notify\.windows\.com)$/.test(url.hostname)) fail(400,'Сервис уведомлений не поддерживается');
    if(remove) await q('DELETE FROM push_devices WHERE endpoint=? AND uid=?').run(url.href,uid);
    else {
      if(!/^[\w-]{87}$/.test(subscription.keys?.p256dh)||!/^[\w-]{22}$/.test(subscription.keys?.auth)) fail(400,'Проверьте ключи подписки');
      await q('INSERT INTO push_devices VALUES(?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET uid=excluded.uid,subscription=excluded.subscription,seen=excluded.seen').run(url.href,uid,JSON.stringify({endpoint:url.href,keys:subscription.keys}),Date.now());
    }
    return {ok:true};
  });
  let sending=false;
  async function deliver() {
    if(!publicKey||sending) return;
    sending=true;
    try {
      const devices=await q(`SELECT p.*,max(n.created_at) latest FROM push_devices p JOIN notifications n ON n.user_id=p.uid
        JOIN users u ON u.id=p.uid WHERE u.blocked=0 AND n.read_at IS NULL AND n.created_at>p.seen
        GROUP BY p.endpoint ORDER BY p.seen LIMIT 20`).all();
      await Promise.all(devices.map(async row=>{
        try {
          await webpush.sendNotification(JSON.parse(row.subscription),JSON.stringify({title:'Рядом',body:'Откройте новые уведомления'}),
            {TTL:300,timeout:8000,vapidDetails:{subject:config.VAPID_SUBJECT,publicKey,privateKey:config.VAPID_PRIVATE_KEY}});
          await q('UPDATE push_devices SET seen=? WHERE endpoint=? AND uid=?').run(row.latest,row.endpoint,row.uid);
        } catch(err) {
          if([404,410].includes(err.statusCode)) await q('DELETE FROM push_devices WHERE endpoint=?').run(row.endpoint);
        }
      }));
    } finally {sending=false;}
  }
  const visible="FROM listings l JOIN users u ON u.id=l.user_id WHERE u.blocked=0 AND status='active' AND moderation='approved' AND expires_at>?";
  async function seo(req,res,url) {
    const item=url.pathname.match(/^\/item\/(\d+)$/);
    const send=(type,body)=>{
      res.writeHead(200,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-cache'});
      res.end(req.method==='HEAD'?'':body);
      return true;
    };
    if(url.pathname==='/robots.txt') return send('text/plain','User-agent: *\nDisallow: /api/\nSitemap: '+baseUrl+'/sitemap.xml\n');
    if(url.pathname==='/sitemap.xml') {
      const rows=await q('SELECT l.id '+visible+' ORDER BY l.updated_at DESC LIMIT 49000').all(Date.now());
      return send('application/xml',`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${rows.map(r=>'<url><loc>'+escape(baseUrl+'/item/'+r.id)+'</loc></url>').join('')}</urlset>`);
    }
    if(!item) return false;
    const l=await q('SELECT l.* '+visible+' AND l.id=?').get(Date.now(),item[1]);
    if(!l) fail(404,'Объявление недоступно');
    const title=escape(l.title+' · '+l.city), photo=JSON.parse(l.photos)[0],canonical=escape(baseUrl+'/item/'+l.id);
    return send('text/html',`<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${title} | Рядом</title><meta name="description" content="${escape(l.description.slice(0,155))}">
    <link rel="canonical" href="${canonical}"><meta property="og:url" content="${canonical}"><meta property="og:title" content="${title}">
    ${photo?'<meta property="og:image" content="'+escape(baseUrl+photo)+'">':''}
    <link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/browse.css"></head>
    <body><main class="page form-wrap"><a href="/">Рядом</a><article class="panel"><h1>${title}</h1>
    ${photo?'<img class="gallery-main" src="'+escape(photo)+'" alt="">':''}<p class="desc">${escape(l.description)}</p>
    <a class="btn btn-primary" href="/#/listing/${l.id}">Открыть объявление</a></article></main></body></html>`);
  }
  return {publicKey,deliver,seo};
}
