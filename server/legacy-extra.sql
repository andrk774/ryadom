CREATE TABLE IF NOT EXISTS account_options(
    uid INTEGER PRIMARY KEY REFERENCES users(id),secret TEXT,recovery TEXT,last_step INTEGER,
    phone TEXT UNIQUE,identity_status TEXT,google TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS device_info(id INTEGER PRIMARY KEY, link TEXT UNIQUE REFERENCES sessions(token_hash) ON DELETE CASCADE,agent TEXT,started INTEGER);
    INSERT OR IGNORE INTO device_info(link,agent,started) SELECT token_hash,'Прежний вход',0 FROM sessions;
    CREATE TABLE IF NOT EXISTS id_requests(id INTEGER PRIMARY KEY,uid INTEGER,reference TEXT,status TEXT DEFAULT 'pending',note TEXT DEFAULT '',created INTEGER);
CREATE TABLE IF NOT EXISTS balances(uid INTEGER PRIMARY KEY,credits INTEGER DEFAULT 0,invite TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS vouchers(code TEXT PRIMARY KEY,amount INTEGER,remaining INTEGER);
    CREATE TABLE IF NOT EXISTS redemptions(uid INTEGER,code TEXT,PRIMARY KEY(uid,code));
    CREATE TABLE IF NOT EXISTS invitations(uid INTEGER PRIMARY KEY,inviter INTEGER,paid INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS placements(id INTEGER PRIMARY KEY,uid INTEGER,item INTEGER,kind TEXT,cost INTEGER,started INTEGER,until INTEGER);
    CREATE INDEX IF NOT EXISTS placement_item ON placements(item,kind,until);
    CREATE TABLE IF NOT EXISTS disputes(id INTEGER PRIMARY KEY,deal INTEGER UNIQUE,uid INTEGER,reason TEXT,decision TEXT,created INTEGER);
    CREATE TABLE IF NOT EXISTS shipments(deal INTEGER PRIMARY KEY,carrier TEXT,tracking TEXT,received INTEGER);
    CREATE TABLE IF NOT EXISTS demo_holds(deal INTEGER PRIMARY KEY,amount INTEGER,fee INTEGER,status TEXT);
    CREATE TABLE IF NOT EXISTS review_queue(item INTEGER PRIMARY KEY,reason TEXT,created INTEGER);
CREATE TABLE IF NOT EXISTS message_quotes (
    message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    original_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS message_reactions (
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji TEXT NOT NULL, PRIMARY KEY(message_id,user_id)
  );
  CREATE TABLE IF NOT EXISTS appointments (
    id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    listing_id INTEGER NOT NULL REFERENCES listings(id), author_id INTEGER NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL, starts INTEGER NOT NULL, ends INTEGER NOT NULL, place TEXT NOT NULL,
    total INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending'
  );
  CREATE INDEX IF NOT EXISTS appointment_listing ON appointments(listing_id,kind,status,ends);
  CREATE INDEX IF NOT EXISTS appointment_chat ON appointments(conversation_id,id);
CREATE TABLE IF NOT EXISTS push_devices(
    endpoint TEXT PRIMARY KEY,uid INTEGER,subscription TEXT,seen INTEGER);
    CREATE INDEX IF NOT EXISTS push_user ON push_devices(uid);
