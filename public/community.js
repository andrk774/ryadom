export const community=[
  {id:'task',name:'Поручения и помощь'},
  {id:'group',name:'Совместные покупки'},
  {id:'lost',name:'Потеряно'},
  {id:'found',name:'Найдено'}
];
export const formats=[
  {id:'rental',name:'Аренда'},{id:'wanted',name:'Ищу товар'},
  {id:'neighbors',name:'Соседи'}, ...community,
  {id:'discount',name:'Распродажи'},{id:'urgent',name:'Срочно'}
];
export const kindName=kind=>formats.find(f=>f.id===kind)?.name || 'Продажа';

export function badges(l) {
  const tags=[];
  if(l.attributes?.kind) tags.push(kindName(l.attributes.kind));
  if(l.attributes?.urgent && Date.now()<l.createdAt+3*86400000) tags.push('Срочно');
  return tags.map(label=>`<span class="tag">${label}</span>`).join(' ');
}
export function neighbors(params,city,esc,hash) {
  if(params.format==='discount') return '<p class="notice">Здесь собраны товары, которые подешевели с прошлого изменения цены.</p>';
  if(params.format!=='neighbors' && !community.some(f=>f.id===params.format)) return '';
  const link=(values,label)=>`<a class="pill" href="${esc(hash({...params,...values,page:''}))}">${esc(label)}</a>`;
  return `<div class="panel"><strong>Соседи</strong> · Выберите город и район в фильтрах
    <div class="browse-tools">${city?link({city,district:''},'Мой город · '+city):''}
    ${formats.filter(f=>f.id==='neighbors'||community.includes(f)).map(f=>link({format:f.id},f.id==='neighbors'?'Все разделы':f.name)).join('')}</div>
    <a href="#/new">Разместить объявление для соседей</a></div>`;
}
export function contactText(kind) {
  return ({task:'Здравствуйте! Могу помочь. ',lost:'Здравствуйте! Возможно, я нашёл вашу вещь. ',
    found:'Здравствуйте! Кажется, это моя вещь. Могу описать её. ',group:'Здравствуйте! Хочу участвовать в покупке. '})[kind] || 'Здравствуйте! Ещё актуально?';
}
