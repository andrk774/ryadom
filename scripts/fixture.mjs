import crypto from 'node:crypto';

import path from 'node:path';
import {createApp as application} from '../server/app.js';
import {portableDb} from '../server/transfer.js';
import {openPostgres} from '../server/postgres.js';

// Legacy fixtures also exercise upgrades from files produced by older versions.
export function createApp(options) {
  const db=portableDb(path.join(options.dataDir,'ryadom.db'));

  db.lock=async()=>{};
  let tail=Promise.resolve();
  db.transaction=fn=>{
    const result=tail.then(async()=>{
      db.exec('BEGIN IMMEDIATE');
      try {const data=await fn(); db.exec('COMMIT');return data;}
      catch(err) {db.exec('ROLLBACK');throw err;}
    });
    tail=result.catch(()=>{});
    return result;
  };
  return application({...options,db});
}
export async function createTestApp(options) {
  if(options.legacy||!process.env.TEST_DATABASE_URL) return createApp(options);
  const db=await openPostgres(process.env.TEST_DATABASE_URL,{schema:'test_'+crypto.randomBytes(16).toString('hex'),temporary:true});
  return application({...options,db});
}
