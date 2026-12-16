import {downloadReady} from './motion.js';

let library;
async function workbook() {
  if (!library) {
    library = new Promise((resolve,reject) => {
      const script = document.createElement('script');
      script.src = '/vendor/exceljs.min.js';
      script.onload = resolve;
      script.onerror = () => {
        library = null;
        reject(new Error('Не удалось загрузить редактор Excel'));
      };
      document.head.append(script);
    });
  }
  await library;
  return new window.ExcelJS.Workbook();
}

function sheet(book, name, columns, rows) {
  const tab = book.addWorksheet(name, {views:[{state:'frozen',ySplit:1}]});
  tab.addRow(columns);
  tab.addRows(rows);
  tab.columns.forEach((column,i) => { column.width = i === 0 ? 38 : 24; });
  const header = tab.getRow(1);
  header.height = 24;
  header.eachCell(cell => {
    cell.font = {bold:true,color:{argb:'FFFFFFFF'}};
    cell.fill = {type:'pattern',pattern:'solid',fgColor:{argb:'FF344BCC'}};
  });
  return tab;
}

async function download(button, filename, populate) {
  if (button.disabled) return;
  button.disabled = true;
  button.setAttribute('aria-busy','true');
  button.querySelector('.action-art')?.remove();
  try {
    const book = await workbook();
    populate(book);
    const bytes = await book.xlsx.writeBuffer();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
    a.download = filename + '.xlsx';
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),30000);
    downloadReady(button);
  } finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
  }
}

export function installExport(view, data, toast) {
  view.querySelector('h1').insertAdjacentHTML('afterend','<button class="btn" id="export-stats">Скачать статистику Excel</button>');
  const button = view.querySelector('#export-stats');
  button.onclick = () => download(button,'ryadom-stats',book => {
    sheet(book,'Объявления',['Название','Номер','Просмотры','В избранном','Обращения','Срок до'],
      data.items.map(l=>[l.title,l.id,l.views,l.favorites,l.contacts,new Date(l.expiresAt).toLocaleDateString('ru-RU')]));
    sheet(book,'По дням',['Дата','Просмотры','Добавления в избранное'],
      data.daily.map(d=>[d.day,d.views,d.favorites]));
  }).catch(e => toast(e.message));
}

const headers = ['Название','Описание','Цена','Категория','Город','Состояние'];
function parse(tab, meta) {
  if (!tab || headers.some((h,i)=>tab.getCell(1,i+1).value !== h)) throw Error('Используйте заголовки из шаблона');
  if (tab.rowCount < 2 || tab.rowCount > 31) throw Error('Укажите от 1 до 30 строк без пропусков');
  const items = [];
  for (let i=2; i<=tab.rowCount; i++) {
    const row = tab.getRow(i);
    const fail = message => { throw Error(`Строка ${i}: ${message}`); };
    const [title,description,amount,group,city,quality] = headers.map((h,j) => {
      const value = row.getCell(j+1).value;
      if (!['number','string'].includes(typeof value) || !String(value).trim()) fail('проверьте поле «'+h+'»');
      return String(value).trim();
    });
    const category = meta.categories.find(c=>c.name === group || c.id === group)?.id;
    const condition = meta.conditions.find(c=>c.name === quality || c.id === quality)?.id;
    if (!category || !condition || !meta.cities.includes(city)) fail('выберите категорию, город и состояние из справочника');
    if (!/^\d+$/.test(amount) || Number(amount)>100000000000) fail('нужна целая неотрицательная цена');
    if (title.length<3 || title.length>100 || description.length<10 || description.length>5000) fail('название от 3 до 100, описание от 10 до 5000 символов');
    items.push({title,description,price:Number(amount),category,city,condition});
  }
  if (new TextEncoder().encode(JSON.stringify({items})).length > 65536) throw Error('Слишком много текста. Разделите таблицу на части');
  return items;
}

export function installImport({view,api,toast,render,meta}) {
  view.querySelector('.result-head').insertAdjacentHTML('afterend',`<details class="panel" id="import-listings">
    <summary>Загрузить объявления из Excel</summary>
    <p>Заполните первый лист шаблона. Допустимо до 30 объявлений без фотографий в одном файле. Общий лимит публикаций — 30 в час.</p>
    <button class="btn" id="download-template">Скачать шаблон</button>
    <label class="field">Файл Excel (.xlsx)<input type="file" accept=".xlsx" id="choose-file"></label>
    <p role="status"></p><div class="table-scroll"></div>
    <button class="btn btn-primary" id="upload-items" hidden></button>
    </details>`);
  const panel = view.querySelector('#import-listings');
  const input = panel.querySelector('input');
  const message = panel.querySelector('p[role=status]');
  const preview = panel.querySelector('.table-scroll');
  const send = panel.querySelector('#upload-items');
  let items;
  const template = panel.querySelector('#download-template');
  template.onclick = () => download(template,'ryadom-template',book => {
    const tab = sheet(book,'Объявления',headers,[]);
    tab.getColumn(2).width = 55;
    const lists = [meta.categories.map(c=>c.name),meta.cities,meta.conditions.map(c=>c.name)];
    sheet(book,'Справочник',headers.slice(3),Array.from({length:Math.max(...lists.map(l=>l.length))},(_,i)=>lists.map(l=>l[i]??'')));
  }).catch(e => toast(e.message));
  input.onchange = async () => {
    items = null;
    send.hidden = true;
    preview.replaceChildren();
    message.textContent = '';
    const file = input.files[0];
    if (!file) return;
    input.disabled = true;
    try {
      if (file.size > 2*1024*1024) throw Error('Выберите файл до 2 МБ');
      const book = await workbook();
      try { await book.xlsx.load(await file.arrayBuffer()); }
      catch { throw Error('Не удалось прочитать файл XLSX'); }
      items = parse(book.worksheets[0],meta);
      const table = document.createElement('table');
      const head = table.createTHead().insertRow();
      headers.forEach(h => { const th = document.createElement('th'); th.textContent=h; head.append(th); });
      const body = table.createTBody();
      for (const item of items) {
        const row = body.insertRow();
        for (const value of [item.title,item.description,item.price,meta.categories.find(c=>c.id===item.category).name,item.city,meta.conditions.find(c=>c.id===item.condition).name]) {
          row.insertCell().textContent = value;
        }
      }
      preview.append(table);
      message.textContent = 'Проверьте данные перед отправкой. Строк: ' + items.length;
      send.textContent = meta.moderationRequired ? 'Отправить на проверку' : 'Опубликовать объявления';
      send.hidden = false;
    } catch (e) { message.textContent = e.message; }
    finally { input.disabled = false; }
  };
  send.onclick = async () => {
    if (!items || send.disabled) return;
    send.disabled = input.disabled = true;
    try {
      const {ids} = await api('/api/listings/import',{method:'POST',body:{items}});
      items = null;
      send.hidden = true;
      if (panel.isConnected) {
        toast('Создано объявлений: '+ids.length, 'listing');
        render();
      }
    } catch (e) { message.textContent = e.message; }
    finally { input.disabled = send.disabled = false; }
  };
}
