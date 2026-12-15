// Rehearse the public catalog separately. No user records, chats, sessions or private uploads.
export async function exportCatalog(db,client) {
  const sql=`SELECT l.id,title,description,l.city,category,price,l.condition,l.created_at,l.expires_at
    FROM listings l JOIN users u ON u.id=l.user_id
    WHERE l.status='active' AND moderation='approved' AND u.blocked=0 AND expires_at>? ORDER BY l.id`;
  const now=Date.now();
  db.exec('BEGIN');
  try {
    const count=db.prepare('SELECT count(*) n FROM ('+sql+')').get(now).n;
    await client.query('BEGIN');
    await client.query(`CREATE TABLE ryadom_public_catalog(
      id bigint PRIMARY KEY,title text NOT NULL,description text NOT NULL,city text NOT NULL,category text NOT NULL,
      price bigint NOT NULL,condition text NOT NULL,created_at bigint NOT NULL,expires_at bigint NOT NULL)`);
    const batch=[];
    async function flush() {
      const values=batch.flatMap(r=>Object.values(r));
      const groups=batch.map((r,i)=>'('+Object.keys(r).map((_,j)=>'$'+(9*i+j+1)).join(',')+')');
      await client.query('INSERT INTO ryadom_public_catalog VALUES '+groups.join(','),values);
      batch.length=0;
    }
    for(const row of db.prepare(sql).iterate(now)) {
      batch.push(row);
      if(batch.length===250) await flush();
    }
    if(batch.length) await flush();
    await client.query('CREATE INDEX ryadom_feed ON ryadom_public_catalog(city,category,created_at DESC)');
    const result=await client.query('SELECT count(*) n FROM ryadom_public_catalog');
    if(Number(result.rows[0].n)!==count) throw Error('Число объявлений не совпало');
    await client.query('COMMIT');
    return count;
  } catch(e) {
    await client.query('ROLLBACK').catch(()=>{});
    throw e;
  } finally {db.exec('ROLLBACK');}
}
