import crypto from 'node:crypto';
import {TOTP,Secret} from 'otpauth';
import QRCode from 'qrcode';
import {createRemoteJWKSet,jwtVerify} from 'jose';

const googleKeys=createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const random=()=>crypto.randomBytes(24).toString('base64url');
const otp=(secret,label='Рядом')=>new TOTP({issuer:'Рядом',label,secret});
const day=86400000;
export function accounts({db,q,route,fail,requireUser,verifyPassword,startSession,sessionToken,limit,baseUrl,config,sendSms}) {

  const pending=new Map();
  const get=async id=>await q('SELECT * FROM account_options WHERE uid=?').get(id)||{};
  const init=async id=>await q('INSERT INTO account_options(uid) VALUES(?) ON CONFLICT DO NOTHING').run(id);
  const link=ctx=>hash(sessionToken(ctx.req)||'');
  function remember(key,data) {
    for(const [id,item] of pending) if(item.until<Date.now()) pending.delete(id);
    pending.set(key,{...data,until:Date.now()+300000});
  }
  function read(key) {
    const item=pending.get(key);
    if(!item || item.until<Date.now()) fail(400,'Срок подтверждения истёк. Начните заново');
    return item;
  }
  async function password(ctx) {
    const user=requireUser(ctx);
    await limit('settings:'+user.id,12,600000);
    if(typeof ctx.body.password!=='string'||!await verifyPassword(ctx.body.password,user.password_hash) ||
      !await q('SELECT 1 FROM sessions JOIN users ON user_id=id WHERE token_hash=? AND password_hash=? AND blocked=0').get(link(ctx),user.password_hash))
      fail(400,'Проверьте текущий пароль и вход в аккаунт');
    await init(user.id);
    return user;
  }
  async function record(res,id,key,alert) {
    const ua=res.req.headers['user-agent']||'';
    const agent=(ua.match(/Edg|Firefox|Chrome|Safari/)?.[0]||'Браузер')+' · '+(ua.match(/Android|iPhone|iPad|Windows|Mac OS|Linux/)?.[0]||'устройство');
    await q('INSERT INTO device_info(link,agent,started) VALUES(?,?,?)').run(key,agent,Date.now());
    if(alert) await q("INSERT INTO notifications(user_id,kind,text,created_at) VALUES(?,'login',?,?)").run(id,'Вход в аккаунт · '+agent,Date.now());
  }
  async function check(id,code) {
    const row=await get(id);
    if(!row.secret) return;
    await limit('factor:'+id,10,300000);
    if(typeof code==='string' && row.recovery && hash(code)===row.recovery) {
      const used=await q('UPDATE account_options SET recovery=NULL,secret=NULL,last_step=NULL WHERE uid=? AND recovery=?').run(id,row.recovery);
      if(!used.changes) fail(400,'Резервный код уже использован');
      await q('DELETE FROM sessions WHERE user_id=?').run(id);
      return;
    }
    const delta=typeof code==='string' && /^\d{6}$/.test(code)?otp(row.secret).validate({token:code,window:1}):null;
    const step=Math.floor(Date.now()/30000)+delta;
    if(delta===null || step<=row.last_step) fail(400,'Введите новый код из приложения или резервный код');
    const used=await q('UPDATE account_options SET last_step=? WHERE uid=? AND secret=? AND (last_step IS NULL OR last_step<?)').run(step,id,row.secret,step);
    if(!used.changes) fail(400,'Введите новый код из приложения или резервный код');
  }
  const google=Boolean(config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET);
  route('GET','/api/account',async ctx=>{
    const id=requireUser(ctx).id, row=await get(id);
    return {factor:!!row.secret,google,linked:!!row.google,sms:!!sendSms,phone:row.phone?.slice(-4),
      identity:row.identity_status,decision:(await q('SELECT note FROM id_requests WHERE uid=? ORDER BY id DESC LIMIT 1').get(id))?.note,
      devices:await q('SELECT id,agent,started,link=? AS current FROM device_info JOIN sessions ON token_hash=link WHERE user_id=? AND expires_at>? ORDER BY started DESC').all(link(ctx),id,Date.now())};
  });
  route('DELETE','/api/account/devices/:id',async ctx=>{
    const id=requireUser(ctx).id;
    if(!(await q('DELETE FROM sessions WHERE user_id=? AND token_hash<>? AND token_hash=(SELECT link FROM device_info WHERE id=?)').run(id,link(ctx),ctx.params.id)).changes) fail(404,'Другой сеанс не найден');
    return {ok:true};
  });
  route('POST','/api/account/factor',async ctx=>{
    const u=await password(ctx);
    const key='factor:'+link(ctx);
    if((await get(u.id)).secret) {
      await check(u.id,ctx.body.code);
      await q('UPDATE account_options SET secret=NULL,recovery=NULL,last_step=NULL WHERE uid=?').run(u.id);
      return {disabled:true};
    }
    if(!ctx.body.code) {
      const secret=new Secret().base32;
      remember(key,{secret});
      return {secret,image:await QRCode.toDataURL(otp(secret,u.email).toString())};
    }
    const {secret}=read(key),recovery=random();
    if(otp(secret).validate({token:String(ctx.body.code)})!==0) fail(400,'Проверьте код и время на устройстве');
    pending.delete(key);
    await q('UPDATE account_options SET secret=?,recovery=?,last_step=? WHERE uid=?').run(secret,hash(recovery),Math.floor(Date.now()/30000),u.id);
    await q('DELETE FROM sessions WHERE user_id=? AND token_hash<>?').run(u.id,link(ctx));
    return {recovery};
  });
  route('POST','/api/account/phone',async ctx=>{
    if(!sendSms) fail(503,'Отправка SMS пока не подключена');
    const u=await password(ctx),key='phone:'+link(ctx);
    if(!ctx.body.code) {
      const phone=String(ctx.body.phone||'').replace(/[\s()-]/g,'');
      if(!/^\+[1-9]\d{9,14}$/.test(phone)) fail(400,'Укажите номер с кодом страны');
      await limit('sms:'+u.id,3,day); await limit('phone:'+hash(phone),5,day);
      const code=String(crypto.randomInt(100000,1000000));
      await sendSms(phone,code);
      remember(key,{phone,code});
      return {sent:true};
    }
    const item=read(key);
    if(item.code!==ctx.body.code) fail(400,'Неверный код');
    pending.delete(key);
    if(!(await q('UPDATE account_options SET phone=? WHERE uid=?').run(item.phone,u.id)).changes) fail(409,'Номер недоступен');
    return {ok:true};
  });
  route('POST','/api/account/identity',async ctx=>{
    const u=requireUser(ctx),ref=ctx.body.reference;
    if(typeof ref!=='string'||!u.email_verified || !/^[a-z0-9-]{6,50}$/i.test(String(ref||''))) fail(400,'Подтвердите почту и укажите номер внешней проверки');
    await init(u.id);
    if(['pending','verified'].includes((await get(u.id)).identity_status)) fail(409,'Заявка уже принята');
    await q('INSERT INTO id_requests(uid,reference,created) VALUES(?,?,?)').run(u.id,ref,Date.now());
    await q("UPDATE account_options SET identity_status='pending' WHERE uid=?").run(u.id);
    return {ok:true};
  });
  route('POST','/api/account/google',async ctx=>{
    if(!google) fail(503,'Google не подключён');
    const redirect=baseUrl+'/';
    if(!ctx.body.code) {
      const uid=ctx.user?(await password(ctx)).id:null;
      const state=random();
      remember(state,{uid,session:uid?link(ctx):null});
      ctx.res.setHeader('Set-Cookie','google_state='+state+'; Path=/; HttpOnly; SameSite=Lax; Max-Age=300'+(baseUrl.startsWith('https:')?'; Secure':''));
      return {url:'https://accounts.google.com/o/oauth2/v2/auth?'+new URLSearchParams({client_id:config.GOOGLE_CLIENT_ID,redirect_uri:redirect,response_type:'code',scope:'openid email',state,prompt:'select_account'})};
    }
    const {state,code}=ctx.body;
    if(!state || !ctx.req.headers.cookie?.split(/;\s*/).includes('google_state='+state)) fail(400,'Повторите вход');
    const item=read(state);
    pending.delete(state);
    const response=await fetch('https://oauth2.googleapis.com/token',{method:'POST',signal:AbortSignal.timeout(12000),
      body:new URLSearchParams({code,client_id:config.GOOGLE_CLIENT_ID,client_secret:config.GOOGLE_CLIENT_SECRET,redirect_uri:redirect,grant_type:'authorization_code'})});
    const result=await response.json();
    if(!result.id_token) fail(400,'Google не подтвердил вход');
    const {payload}=await jwtVerify(result.id_token,googleKeys,{issuer:['accounts.google.com','https://accounts.google.com'],audience:config.GOOGLE_CLIENT_ID});
    if(!payload.sub || !payload.email_verified) fail(400,'Подтвердите почту Google');
    if(item.uid) {
      if(item.session!==link(ctx)||ctx.user?.id!==item.uid || !(await q('UPDATE account_options SET google=? WHERE uid=?').run(payload.sub,item.uid)).changes) fail(409,'Не удалось привязать профиль');
    } else {
      const user=await q('SELECT uid,secret FROM account_options JOIN users ON id=uid WHERE google=? AND blocked=0').get(payload.sub);
      if(!user) fail(400,'Сначала привяжите Google в настройках');
      if(user.secret) fail(400,'При включённом втором факторе используйте вход по паролю с кодом');
      await startSession(ctx.res,user.uid,true);
    }
    return {ok:true};
  });
  route('DELETE','/api/account/google',async ctx=>{
    const user=await password(ctx);
    await q('UPDATE account_options SET google=NULL WHERE uid=?').run(user.id);
    return {ok:true};
  });
  async function trust(id) {
    const row=await get(id);
    const n=(await q("SELECT count(*) n FROM deals d JOIN conversations c ON c.id=d.conversation_id WHERE c.seller_id=? AND d.status='completed'").get(id)).n;
    return {completed:n,phoneVerified:!!row.phone,identityVerified:row.identity_status==='verified'};
  }
  return {record,check,trust,google};
}
