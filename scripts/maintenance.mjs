import path from 'node:path';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs/promises';
import {openPostgres} from '../server/postgres.js';
import {importSQLite} from '../server/transfer.js';
import {createBackup,verifyBackup,restoreBackup,cleanupUploads,referencedUploads} from '../server/backups.js';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dataDir=path.resolve(process.env.DATA_DIR||path.join(root,'data'));
const [command,source,target]=process.argv.slice(2);
if(command==='verify') {
  if(!source) throw Error('Укажите каталог копии');
  console.log(await verifyBackup(path.resolve(source)));
} else {
  const db=await openPostgres();
  try {
    if(command==='backup') console.log(await createBackup(db,dataDir,process.env.BACKUP_DIR||path.join(dataDir,'backups')));
    else if(command==='cleanup') console.log({removed:await cleanupUploads(db,dataDir)});
    else if(command==='restore'||command==='import') {
      const dir=command==='restore'?path.resolve(target||dataDir):dataDir;
      if(command==='restore') {
        if(!source||!target) throw Error('Нужны каталог копии и новый пустой каталог');
        await restoreBackup(path.resolve(source),dir);
      }
      const file=command==='import'&&source?path.resolve(source):path.join(dir,'ryadom.db');
      const counts=await importSQLite(db,file,{validate:async input=>{
        for(const name of await referencedUploads(input)) await fs.access(path.join(dir,'uploads',name));
      }});
      console.log('Перенесено таблиц',Object.keys(counts).length,'пользователей',counts.users,'объявлений',counts.listings);
    } else throw Error('Неизвестная команда');
  } finally {await db.close();}
}
