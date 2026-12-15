import {openPostgres} from '../server/postgres.js';

const email=process.argv[2]?.trim().toLowerCase();
if(!email) throw Error('Укажите email зарегистрированного пользователя');
const db=await openPostgres();
try {
  const result=await db.prepare("UPDATE users SET role='admin',blocked=0 WHERE email=?").run(email);
  if(!result.changes) throw Error('Аккаунт не найден');
  console.log('Аккаунту назначена роль модератора. Обновите страницу.');
} finally {await db.close();}
