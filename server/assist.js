import fs from 'node:fs/promises';
import path from 'node:path';
import {CATEGORIES} from './catalog.js';
import {FIELDS} from './fields.js';

const groups={
  electronics:/телефон|планшет|ноутбук|iphone|samsung|смартфон|монитор|наушник|телевизор/i,
  transport:/автомобиль|машин[ауы]|toyota|lada|мотоцикл|автошин/i,
  realty:/квартир|комнат|дач[ау]|участок/i, clothes:/куртк|кроссов|ботин|платье|рубашк/i,
  kids:/коляск|игрушк|детск/i,hobby:/велосипед|гитар|лыж|палатк|тренаж/i,
  home:/диван|шкаф|стол|кресл|холодильник/i,pets:/кот[её]н|щен|корм/i,
  services:/ремонт|услуг|репетитор/i,jobs:/ваканси|требуется/i
};
const correct=s=>s.replace(/веласипед/gi,'велосипед').replace(/састоян/gi,'состоян').replace(/прадаю/gi,'продаю')
  .replace(/телеффон/gi,'телефон').replace(/ноутбуг/gi,'ноутбук').replace(/[ \t]+/g,' ').trim();
export const risky=s=>/(скинь|скаж|пришл|отправ|назов).{0,32}(код|cvv|cvc|парол)|предоплат.{0,30}(карт|ссылк)|https?:\/\/\S+.{0,40}(оплат|банк)|оплат.{0,40}https?:\/\//i.test(s);
export function assist({q,route,requireUser,fail,limit,config,uploadsDir,validatePhotos}) {
  async function reasons(v,id,user) {
    const warnings=[];
    if(risky(v.title+' '+v.description)) warnings.push('Проверьте запрос оплаты или личных данных');
    if(await q(`SELECT 1 FROM listings WHERE user_id=? AND id<>? AND status IN ('active','scheduled')
        AND title=? AND (description=? OR (?<>'' AND json_extract(photos,'$[0]')=?)) LIMIT 1`)
        .get(user,id,v.title,v.description,v.photos[0]||'',v.photos[0]||'')) warnings.push('Возможный дубликат активного объявления');
    return warnings;
  }
  async function review(v,id,user) {
    const list=await reasons(v,id,user);
    await q('DELETE FROM review_queue WHERE item=?').run(id);
    if(list.length) await q('INSERT INTO review_queue VALUES(?,?,?)').run(id,list.join('. '),Date.now());
  }
  const ai=Boolean(config.AI_KEY && config.AI_MODEL && config.AI_URL?.startsWith('https://'));
  route('POST','/api/assist',async ctx=>{
    const u=requireUser(ctx),v=ctx.body;
    await limit('assist:'+u.id,30,3600000);
    const title=correct(String(v.title||'').slice(0,100)),description=correct(String(v.description||'').slice(0,5000));
    const photos=Array.isArray(v.photos)?v.photos.slice(0,1):[];
    await validatePhotos(photos,u);
    const hints=await reasons({title,description,photos},Number(v.id)||0,u.id);
    if(!photos.length) hints.push('Добавьте фото при дневном свете');
    if(title.length<12) hints.push('Уточните марку или модель в названии');
    if(description.length<70) hints.push('Укажите состояние, комплект и заметные дефекты');
    let model={};
    if(v.cloud===true) {
      if(!ai) fail(503,'Модель не подключена');
      const content=[{type:'text',text:JSON.stringify({title,description,question:String(v.question||'').slice(0,400)})}];
      if(photos[0]) {
        const bytes=await fs.readFile(path.join(uploadsDir,photos[0].slice(9)));
        content.push({type:'image_url',image_url:{url:'data:image/webp;base64,'+bytes.toString('base64')}});
      }
      try {
        const response=await fetch(config.AI_URL,{method:'POST',signal:AbortSignal.timeout(30000),redirect:'error',
          headers:{Authorization:'Bearer '+config.AI_KEY,'Content-Type':'application/json'},
          body:JSON.stringify({model:config.AI_MODEL,response_format:{type:'json_object'},messages:[
            {role:'system',content:'Помоги автору объявления. По тексту и фото ответь JSON на русском с полями title, description, category, attributes, advice. Исправь ошибки. Не выдумывай свойства, состояние и цену. Дай совет по качеству и правилам. Категории '+JSON.stringify(CATEGORIES)+' Характеристики '+JSON.stringify(FIELDS)},
            {role:'user',content}]})});
        model=JSON.parse((await response.json()).choices[0].message.content);
        if(!model||typeof model!=='object') throw Error();
      } catch { fail(502,'Нет ответа модели. Попробуйте локальные подсказки'); }
    }
    const name=typeof model.title==='string'?model.title.slice(0,100):title;
    const category=CATEGORIES.find(c=>c.id===model.category)?.id || Object.keys(groups).find(k=>groups[k].test(name+' '+description)) || CATEGORIES.find(c=>c.id===v.category)?.id;
    const attrs={},text=name+' '+description;
    const parsed={year:text.match(/\b(19\d\d|20[012]\d)\b/)?.[1],brand:text.match(/Apple|Samsung|Xiaomi|Toyota|Lada|Adidas|Nike|Sony|Lenovo/i)?.[0],
      mileage:text.match(/(\d+)\s*км/i)?.[1],area:text.match(/(\d+)\s*м[²2]/i)?.[1],rooms:text.match(/(\d+)[ -]*комн/i)?.[1],size:text.match(/размер\s+(\w+)/i)?.[1]};
    for(const f of FIELDS[category]||[]) {
      const val=model.attributes?.[f.id]??parsed[f.id];
      if(typeof val==='string'||typeof val==='number') attrs[f.id]=String(val).slice(0,50);
    }
    if(typeof model.advice==='string') hints.push(model.advice.slice(0,900));
    const prices=(await q(`SELECT price FROM listings l JOIN users u ON l.user_id=u.id WHERE u.blocked=0 AND l.status='active' AND moderation='approved'
      AND expires_at>? AND category=? AND l.city=? AND price>0 AND json_extract(attributes,'$.kind') IS NULL
      AND l.user_id<>? AND (?='' OR condition=?) ORDER BY l.created_at DESC LIMIT 200`)
      .all(Date.now(),category||'',String(v.city||''),u.id,String(v.condition||''),String(v.condition||''))).map(r=>r.price).sort((a,b)=>a-b);
    const n=prices.length;
    const median=n<3 || v.attributes?.kind?null:(prices[(n-1)>>1]+prices[n>>1])/2;
    return {title:name,description:typeof model.description==='string'?model.description.slice(0,5000):description ||
      (name?[name+'.',v.condition==='new'?'Состояние новое.':v.condition==='used'?'Вещь была в использовании.':'',v.city?'Город — '+v.city+'.':''].filter(Boolean).join(' '):''),
      category,attributes:attrs,hints,median,n};
  });
  return {review,ai};
}
