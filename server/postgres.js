import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import pg from 'pg';

const ddl = readFileSync(new URL('./postgres.sql',import.meta.url),'utf8');
export const tables = [...ddl.matchAll(/^CREATE TABLE (\w+) \(/gm)].map(m=>m[1]);
const identities = new Set([...ddl.matchAll(/^CREATE TABLE (\w+) \(\s+id BIGINT GENERATED/gm)].map(m=>m[1]));
const types = {
  getTypeParser(oid,format) {
    if (format !== 'binary' && (oid === 20 || oid === 1700)) return Number;
    return pg.types.getTypeParser(oid,format);
  }
};

// Only trusted SQL templates are compiled. Values always travel as bind parameters.
function compile(sql) {
  let n=0;
  const insert=sql.match(/^\s*INSERT INTO (\w+)/i)?.[1];
  if (insert && identities.has(insert) && !/\bRETURNING\b/i.test(sql)) sql+=' RETURNING id';
  return sql.replace(/'(?:''|[^'])*'|\?/g,token=>token==='?'?'$'+(++n):token);
}
export async function openPostgres(connectionString=process.env.DATABASE_URL,{schema='ryadom',temporary=false}={}) {
  if(!connectionString) throw Error('Укажите DATABASE_URL для PostgreSQL. Автоматический переход на SQLite отключён.');
  if(!/^[a-z][a-z0-9_]{0,60}$/.test(schema) || (temporary&&!/^test_[a-f0-9]{32}$/.test(schema))) throw Error('Invalid database schema');
  const pool=new pg.Pool({connectionString,max:12,connectionTimeoutMillis:10000,statement_timeout:30000,
    idle_in_transaction_session_timeout:120000,types,options:'-c search_path='+schema+',pg_catalog'});
  pool.on('error',e=>console.error('PostgreSQL connection error',e.code));
  const context=new AsyncLocalStorage();
  const query=(sql,params)=> (context.getStore()||pool).query(sql,params);
  async function transaction(fn,{snapshot=false}={}) {
    if(context.getStore()) return fn();
    const client=await pool.connect();
    try {
      await client.query(snapshot?'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY':'BEGIN');
      const result=await context.run(client,fn);
      await client.query('COMMIT');
      return result;
    } catch(error) {
      await client.query('ROLLBACK').catch(()=>{});
      throw error;
    } finally { client.release(); }
  }
  async function lock(key) {
    if(!context.getStore()) throw Error('Lock requires transaction');
    await query("SELECT pg_advisory_xact_lock(hashtextextended(current_schema() || ':' || $1,0))",[key]);
  }
  try {
    await transaction(async()=>{
      await query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['schema:'+schema]);
      await query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
      if((await query('SELECT current_schema() AS name')).rows[0].name!==schema) throw Error('Unexpected search_path');
      await query('CREATE TABLE IF NOT EXISTS schema_versions(version integer PRIMARY KEY, applied_at timestamptz DEFAULT now())');
      const version=(await query('SELECT max(version) AS n FROM schema_versions')).rows[0].n;
      if(version===null) {
        await query(ddl);
        await query('INSERT INTO schema_versions(version) VALUES (1)');
      } else if(version>3) throw Error('Unsupported PostgreSQL schema version');
      if(version===null || version<2) {
        await query(readFileSync(new URL('./postgres-json.sql',import.meta.url),'utf8'));
        await query('INSERT INTO schema_versions(version) VALUES (2)');
      }
      if(version===null || version<3) {
        await query('ALTER TABLE schema_versions ADD COLUMN imported_at timestamptz');
        await query('INSERT INTO schema_versions(version) VALUES (3)');
      }
    });
  } catch(e) {await pool.end();throw e;}
  function prepare(source) {
    const sql=compile(source);
    return {
      async get(...args) {return (await query(sql,args)).rows[0];},
      async all(...args) {return (await query(sql,args)).rows;},
      async run(...args) {
        const {rowCount,rows}=await query(sql,args);
        return {changes:rowCount,lastInsertRowid:rows[0]?.id};
      }
    };
  }
  async function close() {
    try {if(temporary) await pool.query(`DROP SCHEMA ${schema} CASCADE`);}
    finally {await pool.end();}
  }
  return {postgres:true,prepare,query,transaction,lock,close,schema};
}
