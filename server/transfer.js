import {DatabaseSync,backup} from 'node:sqlite';
import fs from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {openDb} from './db.js';
import {tables} from './postgres.js';

export function portableDb(file) {
  const db=openDb(file);
  db.exec(readFileSync(new URL('./legacy-extra.sql',import.meta.url),'utf8'));
  return db;
}

// One consistent PostgreSQL snapshot. SQLite is only the portable archive format.
export async function snapshot(db,file) {
  const out=portableDb(file);
  try {
    out.exec('BEGIN');
    await db.transaction(async()=>{
      for(const name of tables) {
        await db.query(`DECLARE export_rows CURSOR FOR SELECT * FROM ${name}`);
        let insert;
        while(true) {
          const {rows}=await db.query('FETCH 250 FROM export_rows');
          if(!rows.length) break;
          const columns=Object.keys(rows[0]);
          insert??=out.prepare(`INSERT INTO ${name} (${columns.join(',')}) VALUES (${columns.map(()=>'?').join(',')})`);
          for(const row of rows) insert.run(...columns.map(k=>row[k]));
        }
        await db.query('CLOSE export_rows');
      }
    },{snapshot:true});
    out.exec('COMMIT');
  } finally {out.close();}
}

export async function importSQLite(db,file,{validate}={}) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ryadom-transfer-'));
  const copy=path.join(dir,'input.db');
  try {
    const input=new DatabaseSync(file,{readOnly:true});
    try {
      if(!input.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'").get()) throw Error('Не найдена база Рядом');
      await backup(input,copy);
    } finally {input.close();}
    const source=portableDb(copy);
    try {
      if(source.prepare('PRAGMA integrity_check').get().integrity_check!=='ok' || source.prepare('PRAGMA foreign_key_check').get())
        throw Error('Нарушена целостность исходной базы');
      if(validate) await validate(source);
      const unknown=source.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().filter(r=>!tables.includes(r.name));
      if(unknown.length) throw Error('Неизвестные таблицы. Импорт остановлен без изменений');
      return await db.transaction(async()=>{
        await db.query('LOCK TABLE '+tables.join(',')+' IN ACCESS EXCLUSIVE MODE');
        for(const table of tables) {
          if((await db.query(`SELECT 1 FROM ${table} LIMIT 1`)).rowCount)
            throw Error('Целевая база уже содержит данные. Нужна пустая схема.');
        }
        const counts={};
        for(const table of tables) {
          const columns=(await db.query(`SELECT * FROM ${table} LIMIT 0`)).fields.map(f=>f.name);
          const original=source.prepare('PRAGMA table_info('+table+')').all();
          if(original.length!==columns.length||original.some(c=>!columns.includes(c.name))) throw Error('Различается схема '+table);
          let values=[],groups=[];
          async function flush() {
            await db.query(`INSERT INTO ${table} (${columns.join(',')}) VALUES ${groups.join(',')}`,values);
            values=[];groups=[];
          }
          for(const row of source.prepare('SELECT * FROM '+table).iterate()) {
            groups.push('('+columns.map(k=>'$'+values.push(row[k])).join(',')+')');
            if(groups.length===200) await flush();
          }
          if(groups.length) await flush();
          counts[table]=source.prepare('SELECT COUNT(*) n FROM '+table).get().n;
          if((await db.query('SELECT COUNT(*) n FROM '+table)).rows[0].n!==counts[table]) throw Error('Не совпало количество записей '+table);
          if(columns.includes('id')) {
            const max=source.prepare('SELECT COALESCE(MAX(id),0) AS n FROM '+table).get().n;
            if(!Number.isSafeInteger(max+1)) throw Error('Слишком большой идентификатор');
            await db.query(`ALTER TABLE ${table} ALTER COLUMN id RESTART WITH ${Math.max(1,max+1)}`);
          }
        }
        await db.query('UPDATE schema_versions SET imported_at=now() WHERE version=3');
        return counts;
      });
    } finally {source.close();}
  } finally {await fs.rm(dir,{recursive:true,force:true});}
}
