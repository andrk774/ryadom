export const FIELDS = {
  transport: [
    { id: 'brand', name: 'Марка', type: 'text', maxLength: 50 },
    { id: 'year', name: 'Год выпуска', type: 'number', min: 1900, max: new Date().getFullYear() + 1 },
    { id: 'mileage', name: 'Пробег, км', type: 'number', min: 0, max: 5000000 },
  ],
  realty: [
    { id: 'area', name: 'Площадь, м²', type: 'number', min: 1, max: 1000000, step: 0.1 },
    { id: 'rooms', name: 'Комнаты', type: 'select', options: ['Студия', '1', '2', '3', '4', '5+'] },
    { id: 'deal', name: 'Тип предложения', type: 'select', options: ['Продажа', 'Аренда'] },
  ],
  clothes: [
    { id: 'size', name: 'Размер', type: 'text', maxLength: 20 },
    { id: 'brand', name: 'Бренд', type: 'text', maxLength: 50 },
  ],
  electronics: [{ id: 'brand', name: 'Бренд', type: 'text', maxLength: 50 }, { id: 'model', name: 'Модель', type: 'text', maxLength: 60 }],
};

export function validateAttributes(category, input, fail) {
  if (input === undefined) return {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, 'Некорректные характеристики');
  const result = {};
  if (input.kind && input.kind !== 'sale') {
    if (!['rental','wanted','task','group','lost','found'].includes(input.kind)) fail(400,'Неизвестный тип объявления');
    result.kind = input.kind;
  }
  if(input.store) {
    if(typeof input.store!=='string' || input.store.trim().length<2 || input.store.length>50)
      fail(400,'Название магазина должно содержать от 2 до 50 символов');
    result.store=input.store.trim();
  }
  if (input.video) result.video=input.video;
  if (input.urgent===true) result.urgent=true;
  if (input.bundle) {
    if (typeof input.bundle !== 'string') fail(400,'Проверьте состав комплекта');
    const lines = input.bundle.split('\n').map(s => s.trim()).filter(Boolean);
    if (lines.length < 2 || lines.length > 20 || lines.some(s=>s.length>100)) {
      fail(400,'В комплекте должно быть от 2 до 20 позиций, до 100 символов в строке');
    }
    result.bundle = lines.join('\n');
  }
  if (input.exchange) {
    if (typeof input.exchange !== 'string' || !input.exchange.trim() || input.exchange.length>300) fail(400,'Укажите условия обмена до 300 символов');
    result.exchange = input.exchange.trim();
  }
  for (const field of FIELDS[category] || []) {
    let v = input[field.id];
    if (v === '' || v === null || v === undefined) continue;
    if (field.type === 'number') {
      if (!['number', 'string'].includes(typeof v)) fail(400, `Некорректное поле: ${field.name}`);
      v = Number(v);
      if (!Number.isFinite(v) || v < field.min || v > field.max || (!field.step && !Number.isInteger(v))) fail(400, `Некорректное поле: ${field.name}`);
    } else {
      if (typeof v !== 'string') fail(400, `Некорректное поле: ${field.name}`);
      v = v.trim();
      if (v.length > (field.maxLength || 60) || (field.options && !field.options.includes(v))) fail(400, `Некорректное поле: ${field.name}`);
    }
    result[field.id] = v;
  }
  return result;
}

// Used by both the feed and saved-search matching, with whitelisted JSON paths.
export function listingFilters(query, alias = 'l') {
  const where = [], args = [];
  const text = s => String(s).toLowerCase().replaceAll('ё', 'е');
  if (['rental','wanted','task','group','lost','found'].includes(query.get('format'))) {
    where.push(`json_extract(${alias}.attributes,'$.kind') = ?`);
    args.push(query.get('format'));
  }
  const kind = "json_extract("+alias+".attributes,'$.kind')";
  if (query.get('format')==='neighbors') where.push(kind+" IN ('task','group','lost','found')");
  if (query.get('format')==='discount') where.push(kind+" IS NULL",`${alias}.price < (SELECT price FROM price_history WHERE listing_id=${alias}.id ORDER BY id DESC LIMIT 1 OFFSET 1)`);
  if (query.get('format')==='urgent') {
    where.push(`json_extract(${alias}.attributes,'$.urgent') IS NOT NULL AND ${alias}.created_at>?`);
    args.push(Date.now()-3*86400000);
  }
  if(query.get('store') && query.get('seller')) {
    where.push(`json_extract(${alias}.attributes,'$.store')=?`);
    args.push(query.get('store'));
  }
  if (!query.get('format') && query.get('max')==='0') where.push(kind+" IS NULL");
  if (query.get('format') === 'bundle') where.push(`json_extract(${alias}.attributes,'$.bundle') IS NOT NULL`);
  if (query.get('format') === 'exchange') where.push(`json_extract(${alias}.attributes,'$.exchange') IS NOT NULL`);
  if (['1', '7', '30'].includes(query.get('days'))) {
    where.push(`${alias}.created_at >= ?`);
    args.push(Date.now() - Number(query.get('days')) * 86400000);
  }
  if (query.get('district')) { where.push(`${alias}.district = ?`); args.push(query.get('district').trim()); }
  if (query.get('lat') !== null && query.get('lon') !== null && query.get('radius')) {
    const [lat,lon,radius] = ['lat','lon','radius'].map(k=>Number(query.get(k)));
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat)<=90 && Math.abs(lon)<=180 && radius>0 && radius<=500) {
      where.push(`distance_km(?, ?, ${alias}.latitude, ${alias}.longitude) <= ?`); args.push(lat,lon,radius);
    } else { where.push('0 = 1'); }
  }
  for (const word of text(query.get('q') || '').split(/\s+/).filter(Boolean).slice(0, 8)) {
    where.push(`${alias}.search_text LIKE ? ESCAPE '\\'`);
    args.push(`%${word.replace(/[\\%_]/g, '\\$&')}%`);
  }
  for (const field of ['category', 'city', 'condition', 'seller']) {
    if (query.get(field)) { where.push(`${alias}.${field === 'seller' ? 'user_id' : field} = ?`); args.push(query.get(field)); }
  }
  for (const [key, op] of [['min', '>='], ['max', '<=']]) {
    if (query.get(key) !== null && query.get(key) !== '' && Number.isFinite(Number(query.get(key)))) {
      where.push(`${alias}.price ${op} ?`); args.push(Number(query.get(key)));
    }
  }
  for (const field of FIELDS[query.get('category')] || []) {
    const json = `json_extract(${alias}.attributes, '$.${field.id}')`;
    for (const [key, op] of field.type === 'number' ? [[`attr_${field.id}_min`, '>='], [`attr_${field.id}_max`, '<=']] : [[`attr_${field.id}`, '=']]) {
      const value = query.get(key);
      if (value === null || value === '') continue;
      if (field.type === 'number') {
        if (!Number.isFinite(Number(value))) continue;
        where.push(`CAST(${json} AS NUMERIC) ${op} ?`); args.push(Number(value));
      } else { where.push(`lower(${json}) = lower(?)`); args.push(value.trim()); }
    }
  }
  return { where, args };
}
