import {DatabaseSync} from 'node:sqlite';
import path from 'node:path';
import pg from 'pg';
import {exportCatalog} from '../server/catalog-pg.js';
if(!process.env.CATALOG_PG_URL) throw Error('Укажите CATALOG_PG_URL для отдельной базы');
const db=new DatabaseSync(path.join(process.env.DATA_DIR||'data','ryadom.db'),{readOnly:true});
const client=new pg.Client({connectionString:process.env.CATALOG_PG_URL,connectionTimeoutMillis:10000});
try {
  await client.connect();
  console.log('Скопировано объявлений',await exportCatalog(db,client));
} finally {
  db.close();
  await client.end();
}
