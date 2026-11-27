export function upgradeMarket(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const additions = {
      listings: { published_price: 'INTEGER', price_revision: 'INTEGER NOT NULL DEFAULT 0' },
      reviews: { deal_id: 'INTEGER REFERENCES deals(id)', reply: "TEXT NOT NULL DEFAULT ''", hidden: 'INTEGER NOT NULL DEFAULT 0' },
      reports: { review_id: 'INTEGER REFERENCES reviews(id)' },
    };
    db.exec(`
      CREATE TABLE IF NOT EXISTS seller_follows (
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        seller_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL, PRIMARY KEY(user_id,seller_id)
      );
      CREATE TABLE IF NOT EXISTS offers (
        id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL REFERENCES conversations(id),
        amount INTEGER NOT NULL CHECK(amount >= 0), status TEXT NOT NULL DEFAULT 'pending',
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_offer_pending ON offers(conversation_id) WHERE status='pending';
      CREATE TABLE IF NOT EXISTS deals (
        id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL REFERENCES conversations(id),
        listing_id INTEGER NOT NULL REFERENCES listings(id), status TEXT NOT NULL DEFAULT 'reserved',
        seller_confirmed INTEGER NOT NULL DEFAULT 0, buyer_confirmed INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_deal_live ON deals(listing_id) WHERE status IN ('reserved','completed');
      CREATE TABLE IF NOT EXISTS appeals (
        id INTEGER PRIMARY KEY, listing_id INTEGER NOT NULL REFERENCES listings(id),
        user_id INTEGER NOT NULL REFERENCES users(id), reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open', response TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_appeal_open ON appeals(listing_id) WHERE status='open';
    `);
    for (const [table, fields] of Object.entries(additions)) {
      const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name));
      for (const [name, type] of Object.entries(fields)) if (!columns.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    }
    db.exec("UPDATE listings SET published_price=price WHERE published_price IS NULL AND moderation='approved'; PRAGMA user_version=3; COMMIT");
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
