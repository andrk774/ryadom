import {accounts} from './account.js';
import {business} from './business.js';
import {assist} from './assist.js';
import {channels} from './channels.js';
import {encodeClip} from './media.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { normalizeText, searchText } from './db.js';
import { CATEGORIES, CITIES, CONDITIONS } from './catalog.js';
import { installSocial } from './social.js';
import QRCode from 'qrcode';
import sharp from 'sharp';
import { FIELDS, validateAttributes, listingFilters } from './fields.js';
import { installFeatures, notifyMatches } from './features.js';
import { createMailer } from './mail.js';
import { createAbuse } from './abuse.js';
import { installOperations } from './operations.js';
import { installMarket } from './market.js';
import { locationFields } from './location.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const scrypt = promisify(crypto.scrypt);

const SESSION_TTL = 30 * 24 * 3600 * 1000;
const MAX_JSON = 64 * 1024;
const MAX_UPLOAD = 10 * 1024 * 1024;
const MAX_PHOTOS = 10;
const PAGE_SIZE = 24;
const CLIP_NAME = /^[a-f0-9]{32}\.(ogg|webm)$/;
const UPLOAD_NAME = /^[a-f0-9]{32}\.(jpg|png|webp)$/;
const MIME = {
  '.webmanifest': 'application/manifest+json',
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.ogg':'audio/ogg', '.webm':'video/webm',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
};
const SORTS = {
  new: 'l.created_at DESC, l.id DESC',
  price_asc: 'l.price ASC, l.id DESC',
  price_desc: 'l.price DESC, l.id DESC',
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new HttpError(status, message); };

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${(await scrypt(password, salt, 64)).toString('hex')}`;
}

async function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  const actual = await scrypt(password, salt, 64);
  return crypto.timingSafeEqual(actual, Buffer.from(hash, 'hex'));
}

function detectImage(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length > 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        chunks.length = 0;
        reject(new HttpError(413, 'Слишком большой запрос'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const str = (value) => (typeof value === 'string' ? value.trim() : '');
const toInt = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
};

export function createApp({ db, dataDir, cookieSecure = false, trustProxy = false, moderationRequired = false,
  baseUrl = 'http://127.0.0.1:3000', sendMail = createMailer({ dataDir }), listingDays = 30, backupDir,
  abuseProtection = true, captchaSiteKey = '', captchaSecretKey = '', verifyCaptcha, config=process.env, sendSms }) {
  const uploadsDir = path.join(dataDir, 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  if(!db) throw Error('PostgreSQL connection required');
  const q = (sql) => db.prepare(sql);

  const abuse = createAbuse({ db, fail, siteKey: captchaSiteKey, secretKey: captchaSecretKey, hostname: new URL(baseUrl).hostname, verifyCaptcha });
  const limit = abuse.limit;
  function clientIp(req) {
    if (trustProxy) {
      const forwarded = str(req.headers['x-forwarded-for']).split(',').pop().trim();
      if (forwarded) return forwarded;
    }
    return req.socket.remoteAddress;
  }

  // --- sessions ---
  const tokenHash = (token) => crypto.createHash('sha256').update(token).digest('hex');
  function sessionCookie(value, maxAge) {
    return `sid=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${cookieSecure ? '; Secure' : ''}`;
  }
  async function startSession(res, userId, alert=false) {
    const token = crypto.randomBytes(32).toString('base64url');
    await q('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
    await q('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run(tokenHash(token), userId, Date.now() + SESSION_TTL);
    await account.record(res,userId,tokenHash(token),alert);
    res.setHeader('Set-Cookie', sessionCookie(token, SESSION_TTL / 1000));
  }
  function sessionToken(req) {
    const match = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || '');
    return match ? match[1] : null;
  }
  async function currentUser(req) {
    const token = sessionToken(req);
    if (!token) return null;
    return await q(`SELECT u.* FROM sessions s
              JOIN users u ON u.id = s.user_id
              WHERE s.token_hash = ? AND s.expires_at > ? AND u.blocked = 0`).get(tokenHash(token), Date.now()) || null;
  }
  const storefront = async id => await q('SELECT handle, cover FROM storefronts WHERE user_id=?').get(id) || {};
  const publicUser = async (u) => ({ id: u.id, name: u.name, email: u.email, city: u.city, createdAt: u.created_at,
    ...await storefront(u.id), about: u.about, avatar: u.avatar, emailVerified: Boolean(u.email_verified), role: u.role, emailNotifications: Boolean(u.email_notifications) });

  // --- serializers ---
  async function sellerSummary(userId) {
    const u = await q('SELECT id, name, city, created_at, about, avatar, email_verified, blocked FROM users WHERE id = ?').get(userId);
    const r = await q('SELECT AVG(rating) AS avg, COUNT(*) AS n FROM reviews WHERE seller_id = ? AND hidden=0').get(userId);
    return {
      id: u.id, name: u.name, city: u.city, createdAt: u.created_at, about: u.about, avatar: u.avatar, emailVerified: Boolean(u.email_verified), blocked: Boolean(u.blocked),
      ...await storefront(userId),...await account.trust(userId),business:!!await biz.active(userId,'business'), rating: r.n ? Math.round(r.avg * 10) / 10 : null, reviewCount: r.n,
    };
  }
  const serialize = async (l) => ({
    promotions:await biz.flags(l.id),
    id: l.id, title: l.title, description: l.description, price: l.price,
    category: l.category, city: l.city, condition: l.condition, status: l.status,
    photos: JSON.parse(l.photos), views: l.views, userId: l.user_id,
    publishAt: l.status === 'scheduled' ? l.created_at : null,
    createdAt: l.created_at, updatedAt: l.updated_at, isFavorite: Boolean(l.is_favorite),
    attributes: JSON.parse(l.attributes || '{}'), moderation: l.moderation, moderationNote: l.moderation_note, district: l.district, latitude: l.latitude, longitude: l.longitude, expiresAt: l.expires_at,
  });
  const SELECT_LISTING = `SELECT l.*, EXISTS(
      SELECT 1 FROM favorites f WHERE f.listing_id = l.id AND f.user_id = ?
    ) AS is_favorite FROM listings l`;

  async function getListing(id, viewer) {
    const row = await q(`${SELECT_LISTING} WHERE l.id = ? AND l.status != 'deleted'`).get(viewer?.id ?? 0, id);
    if (!row) fail(404, 'Объявление не найдено');
    if (viewer?.id !== row.user_id && viewer?.role !== 'admin' &&
      (row.status === 'scheduled' || row.moderation !== 'approved' || (await q('SELECT blocked FROM users WHERE id = ?').get(row.user_id)).blocked)) fail(404, 'Объявление не найдено');
    return row;
  }
  async function getOwnListing(id, user) {
    const row = await getListing(id, user);
    if (row.user_id !== user.id) fail(403, 'Это не ваше объявление');
    return row;
  }

  async function validateListing(input, user) {
    const title = str(input.title);
    const description = str(input.description);
    const price = toInt(input.price);
    const { category, city, condition } = input;
    if (title.length < 3 || title.length > 100) fail(400, 'Название: от 3 до 100 символов');
    if (description.length < 10 || description.length > 5000) fail(400, 'Описание: от 10 до 5000 символов');
    if (price === null || price > 100_000_000_000) fail(400, 'Укажите корректную цену');
    if (!CATEGORIES.some((c) => c.id === category)) fail(400, 'Выберите категорию');
    if (!CITIES.includes(city)) fail(400, 'Выберите город');
    if (!CONDITIONS.some((c) => c.id === condition)) fail(400, 'Выберите состояние');
    if(input.attributes?.kind==='found' && price!==0) fail(400,'Укажите нулевую цену для найденной вещи');
    const photos = input.photos ?? [];
    await validatePhotos(photos, user, false);
    await validateVideo(input.attributes?.video,user);
    return { title, description, price, category, city, condition, photos: [...new Set(photos)], attributes: validateAttributes(category, input.attributes, fail), ...locationFields(input, fail) };
  }

  async function validateVideo(url,user) {
    if(!url) return;
    if(typeof url!=='string' || !/^\/uploads\/[a-f0-9]{32}\.webm$/.test(url) ||
      !await q('SELECT 1 FROM uploads WHERE filename=? AND user_id=? AND private=0').get(url.slice(9),user.id))
      fail(400,'Выберите своё видео для объявления');
  }
  async function validatePhotos(photos, user, privatePhotos = false) {
    if (!Array.isArray(photos)) fail(400, 'Некорректные фотографии');
    if (photos.length > MAX_PHOTOS) fail(400, `Не больше ${MAX_PHOTOS} фотографий`);
    for (const url of photos) {
      const name = typeof url === 'string' && url.startsWith('/uploads/') ? url.slice(9) : '';
      const owned = (UPLOAD_NAME.test(name) || (privatePhotos && CLIP_NAME.test(name)))
        && await q('SELECT 1 AS ok FROM uploads WHERE filename = ? AND user_id = ? AND private = ?').get(name, user.id, Number(privatePhotos));
      if (!owned) fail(400, 'Некорректная фотография');
    }
    return photos;
  }

  function requireUser(ctx) {
    if (!ctx.user) fail(401, 'Войдите в аккаунт');
    if (ctx.user.blocked) fail(403, 'Аккаунт заблокирован');
    return ctx.user;
  }

  async function addMessage(conversationId, senderId, rawText, attachments = []) {
    const text = str(rawText);
    if ((!text && !attachments.length) || text.length > 2000) fail(400, 'Добавьте текст или вложение (до 2000 символов)');
    await validatePhotos(attachments, { id: senderId }, true);
    if (attachments.length > 3) fail(400, 'До 3 вложений в сообщении');
    const conv = await q('SELECT * FROM conversations WHERE id = ?').get(conversationId);
    if (await operations.isBlocked(conv.buyer_id, conv.seller_id)) fail(403, 'Переписка недоступна: один из участников заблокирован');
    if (await q('SELECT 1 FROM users WHERE id IN (?,?) AND blocked = 1').get(conv.buyer_id, conv.seller_id)) fail(403, 'Участник переписки заблокирован');
    await limit(`msg:${senderId}`, 60, 60_000);
    const now = Date.now();
    const inserted = await q('INSERT INTO messages (conversation_id, sender_id, text, attachments, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(conversationId, senderId, text, JSON.stringify(attachments), now);
    await q('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now, conversationId);
    await operations.messageSent(conv, senderId);
    return Number(inserted.lastInsertRowid);
  }

  // --- routes ---
  const routes = [];
  function route(method, pattern, handler, options = {}) {
    const regex = new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>\\d+)')}$`);
    routes.push({ method, regex, handler, options });
  }

  const shared={db,q,route,fail,requireUser,limit,config,baseUrl};
  const account=accounts({...shared,verifyPassword,startSession,sessionToken,sendSms});
  const channel=channels(shared);
  const helper=assist({...shared,uploadsDir,validatePhotos});
  route('GET', '/api/meta', () => ({ categories: CATEGORIES, cities: CITIES, conditions: CONDITIONS, fields: FIELDS,google:account.google,pushKey:channel.publicKey,ai:helper.ai, moderationRequired, listingDays, captchaSiteKey }));

  route('GET', '/api/me', async ({ user }) => {
    if (!user) return { user: null, unread: 0 };
    const { n } = await q(`SELECT COUNT(*) AS n FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
      WHERE (c.buyer_id = ? OR c.seller_id = ?) AND m.sender_id != ? AND m.read_at IS NULL`)
      .get(user.id, user.id, user.id);
    return { user: await publicUser(user), unread: n, notifications: (await q('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(user.id)).n };
  });

  route('POST', '/api/auth/register', async ({ req, res, body }) => {
    await limit(`auth:${clientIp(req)}`, 30, 600_000);
    const name = str(body.name);
    const email = str(body.email).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    const city = CITIES.includes(body.city) ? body.city : CITIES[0];
    if (name.length < 2 || name.length > 40) fail(400, 'Имя: от 2 до 40 символов');
    if (email.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Некорректный email');
    if (password.length < 8 || password.length > 200) fail(400, 'Пароль: минимум 8 символов');
    const hash = await hashPassword(password);
    if (await q('SELECT 1 AS ok FROM users WHERE email = ?').get(email)) fail(409, 'Этот email уже зарегистрирован');
    const { lastInsertRowid } = await q('INSERT INTO users (name, email, password_hash, city, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(name, email, hash, city, Date.now());
    const id = Number(lastInsertRowid);
    await biz.refer(id,body.invite);
    await startSession(res, id);
    try { await features.issueToken(await q('SELECT * FROM users WHERE id = ?').get(id), 'verify'); }
    catch { console.error('Не удалось отправить подтверждение почты'); }
    return { user: await publicUser(await q('SELECT * FROM users WHERE id = ?').get(id)) };
  }, { status: 201 });

  // Verifying against a dummy hash keeps response time the same for unknown emails.
  const dummyHash = `${'0'.repeat(32)}:${crypto.scryptSync('x', '0'.repeat(32), 64).toString('hex')}`;
  route('POST', '/api/auth/login', async ({ req, res, body }) => {
    await limit(`auth:${clientIp(req)}`, 30, 600_000);
    const email = str(body.email).toLowerCase();
    const password = typeof body.password === 'string' ? body.password.slice(0, 200) : '';
    const row = await q('SELECT * FROM users WHERE email = ?').get(email);
    const ok = await verifyPassword(password, row ? row.password_hash : dummyHash);
    if (!row || !ok) fail(401, 'Неверный email или пароль');
    const latest = await q('SELECT * FROM users WHERE id = ?').get(row.id);
    if (latest.blocked) fail(403, 'Аккаунт заблокирован');
    if (latest.password_hash !== row.password_hash) fail(401, 'Пароль изменился. Войдите снова.');
    await account.check(row.id,body.code);
    await startSession(res, row.id,true);
    return { user: await publicUser(row) };
  });

  route('POST', '/api/auth/logout', async ({ req, res }) => {
    const token = sessionToken(req);
    if (token) await q('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash(token));
    res.setHeader('Set-Cookie', sessionCookie('', 0));
    return { ok: true };
  });

  route('GET', '/api/listings', async ({ query, user }) => {
    let correction = null;
    const original = listingFilters(query);
    if (query.get('q') && query.get('exact') !== '1' && !await q(`SELECT 1 FROM listings l WHERE l.status='active' AND l.moderation='approved' AND l.expires_at>? AND EXISTS(SELECT 1 FROM users u WHERE u.id=l.user_id AND u.blocked=0) ${original.where.length?'AND '+original.where.join(' AND '):''} LIMIT 1`).get(Date.now(),...original.args)) {
      correction=(await market.suggest(query)).correction;
      if(correction) {query=new URLSearchParams(query);query.set('q',correction);}
    }
    const filters = listingFilters(query);
    const where = ["l.status = 'active'", "l.moderation = 'approved'", 'EXISTS (SELECT 1 FROM users u WHERE u.id = l.user_id AND u.blocked = 0)', ...filters.where];
    where.push('l.expires_at > ?');
    const args = [...filters.args, Date.now()];

    const clause = where.join(' AND ');
    const total = (await q(`SELECT COUNT(*) AS n FROM listings l WHERE ${clause}`).get(...args)).n;
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const page = Math.min(Math.max(1, toInt(query.get('page')) ?? 1), pages);
    const sort=query.get('sort');
    const order=Object.hasOwn(SORTS,sort) && sort!=='new'?SORTS[sort]:biz.order(query)+SORTS.new;
    const rows = await q(`${SELECT_LISTING} WHERE ${clause} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .all(user?.id ?? 0, ...args, PAGE_SIZE, (page - 1) * PAGE_SIZE);
    const banner=page===1?await q(`SELECT l.id,l.title,l.city,l.photos FROM listings l JOIN placements p ON p.item=l.id
      WHERE ${clause} AND p.kind='banner' AND p.until>? ORDER BY p.started DESC LIMIT 1`).get(...args,Date.now()):null;
    return { items: await Promise.all(rows.map(serialize)), total, page, pages, correction, banner:banner?{...banner,photo:JSON.parse(banner.photos)[0]}:null };
  });

  route('GET', '/api/selection', async ({query, user}) => {
    const visible = `l.status='active' AND l.moderation='approved' AND l.expires_at>?
      AND EXISTS(SELECT 1 FROM users u WHERE u.id=l.user_id AND u.blocked=0)`;
    const select = async (condition, args, order = 'l.created_at DESC') =>
      await Promise.all((await q(`${SELECT_LISTING} WHERE ${visible} AND ${condition} ORDER BY ${order} LIMIT 24`)
        .all(user?.id ?? 0, Date.now(), ...args)).map(serialize));
    const mode = query.get('mode');
    if (mode === 'popular') {
      return {items: await select('l.city=?', [query.get('city') || ''], 'l.views DESC, l.id DESC')};
    }
    if (!['compare','history','picks'].includes(mode)) fail(400, 'Неизвестная подборка');
    const ids = [...new Set((query.get('ids') || '').split(',').map(Number)
      .filter(n => Number.isSafeInteger(n) && n > 0))].slice(0, mode === 'compare' ? 4 : 24);
    if (!ids.length) return {items: []};
    const slots = ids.map(() => '?').join(',');
    const recent = (await select(`l.id IN (${slots})`, ids)).sort((a,b) => ids.indexOf(a.id) - ids.indexOf(b.id));
    if (mode !== 'picks' || !recent.length) return {items: recent};
    const categories = [...new Set(recent.map(l => l.category))].slice(0,3);
    const items = await select(`l.id NOT IN (${slots}) AND l.category IN (${categories.map(() => '?').join(',')})`,
      [...ids,...categories], 'l.views DESC, l.created_at DESC');
    return {items};
  });

  route('GET','/api/me/stores',async ctx=>({
    names:(await q(`SELECT DISTINCT json_extract(attributes,'$.store') AS name FROM listings
      WHERE user_id=? AND status!='deleted' AND json_extract(attributes,'$.store') IS NOT NULL
      ORDER BY name`).all(requireUser(ctx).id)).map(row=>row.name)
  }));

  route('GET', '/api/me/listings', async (ctx) => {
    const user = requireUser(ctx);
    const rows = await q(`${SELECT_LISTING} WHERE l.user_id = ? AND l.status != 'deleted' ORDER BY l.created_at DESC`)
      .all(user.id, user.id);
    return { items: await Promise.all(rows.map(serialize)) };
  });

  route('GET', '/api/listings/:id/qr', async ({ params }) => {
    const listing = await getListing(params.id, null);
    if (listing.status !== 'active' || listing.expires_at <= Date.now()) fail(404, 'Объявление недоступно');
    const url = new URL('/#/listing/' + listing.id, baseUrl).href;
    return {url, image:await QRCode.toDataURL(url, {width:264,margin:4})};
  });

  route('GET', '/api/listings/:id', async ({ params, user, req }) => {
    const row = await getListing(params.id, user);
    if (row.status !== 'scheduled' && row.user_id !== user?.id) {
      if (await operations.recordView(row.id, user ? `user:${user.id}` : `ip:${clientIp(req)}`)) row.views += 1;
    }
    const prices = await q('SELECT price, recorded_at AS time FROM price_history WHERE listing_id=? ORDER BY id DESC LIMIT 30').all(row.id);
    const listing = await serialize(row);
    return {listing, seller:await sellerSummary(row.user_id), prices,
      unavailable:listing.attributes.kind==='rental' ? await social.availability(row.id) : []};
  });

  function listingSearchText(v) {
    return searchText(v.title, [v.description,v.attributes.bundle,v.attributes.exchange].filter(Boolean).join(' '));
  }

  function publicationTime(value) {
    if (value == null) return null;
    if (!Number.isSafeInteger(value) || value <= Date.now() || value > 8640000000000000 - listingDays * 86400000) {
      fail(400, 'Укажите дату публикации в будущем');
    }
    return value;
  }

  async function createListing(user, body) {
    const v = await validateListing(body, user);
    const now = Date.now();
    const at = publicationTime(body.publishAt);
    const start = at ?? now;
    const { lastInsertRowid } = await q(`INSERT INTO listings
      (user_id, title, description, price, category, city, condition, photos, search_text, created_at, updated_at, attributes, moderation, district, latitude, longitude, expires_at, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      user.id, v.title, v.description, v.price, v.category, v.city, v.condition,
      JSON.stringify(v.photos), listingSearchText(v), start, now, JSON.stringify(v.attributes), moderationRequired ? 'pending' : 'approved', v.district, v.latitude, v.longitude, start + listingDays * 86400000, at ? 'scheduled' : 'active',
    );
    const id = Number(lastInsertRowid);
    await helper.review(v,id,user.id);
    if (!at) await notifyListing(id);
    return await serialize(await getListing(id,user));
  }

  route('POST', '/api/listings', async ctx => {
    const user = requireUser(ctx);
    await limit(`listing:${user.id}`, 30, 3600_000);
    return {listing: await market.transaction(async () => await createListing(user, ctx.body))};
  }, { status: 201 });

  route('POST', '/api/listings/import', async ctx => {
    const user = requireUser(ctx);
    const items = ctx.body.items;
    if (!Array.isArray(items) || !items.length || items.length > 30) fail(400,'Импортируйте от 1 до 30 строк');
    await limit(`import:${user.id}`, 30, 3600_000);
    const ids = await market.transaction(async () => {
      const result=[];
      for(const [index,body] of items.entries()) {
      await limit(`listing:${user.id}`,30,3600_000);
      if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400,`Строка ${index+2}: некорректное объявление`);
      try { result.push((await createListing(user,body)).id); }
      catch (error) {
        if (error instanceof HttpError) fail(error.status,`Строка ${index+2}: ${error.message}`);
        throw error;
      }
      }
      return result;
    });
    return {ids};
  }, {status:201});

  route('PATCH', '/api/listings/:id', async (ctx) => {
    const user = requireUser(ctx);
    const row = await getOwnListing(ctx.params.id, user);
    const v = await validateListing({ ...await serialize(row), ...ctx.body }, user);
    if (v.attributes.kind !== JSON.parse(row.attributes).kind) fail(409,'Тип опубликованного объявления нельзя изменить');
    const scheduled = row.status === 'scheduled';
    if (!scheduled && ctx.body.publishAt != null) fail(400,'Запланировать можно только новое объявление');
    if (scheduled && ctx.body.status && ctx.body.status !== 'active') fail(400,'Измените время или удалите объявление');
    const at = scheduled && ctx.body.status !== 'active'
      ? (Object.hasOwn(ctx.body,'publishAt') ? publicationTime(ctx.body.publishAt) : row.created_at)
      : null;
    const status = scheduled ? (at ? 'scheduled' : 'active') : ctx.body.status ?? row.status;
    if ((!scheduled && !['active', 'sold', 'archived', 'reserved'].includes(status)) || (status==='reserved' && row.status!=='reserved')) fail(400, 'Некорректный статус');
    const contentChanged = ['title','description','price','category','city','condition','photos','attributes','district','latitude','longitude'].some(key => Object.hasOwn(ctx.body, key));
    if (status==='sold' && v.attributes.kind) fail(409,'Для этого типа объявления доступно снятие с публикации');
    if ((await social.availability(row.id)).length && contentChanged) fail(409,'Дождитесь завершения аренды или отмените бронь');
    const liveDeal=await q("SELECT 1 FROM deals WHERE listing_id=? AND status IN ('reserved','completed')").get(row.id);
    if (liveDeal && (status!==row.status || contentChanged)) fail(409,'Сначала отмените бронь в переписке; завершённую сделку нельзя изменить');
    const republishing = status === 'active' && row.status !== 'active';
    const moderation = moderationRequired && (contentChanged || (republishing && !scheduled)) ? 'pending' : row.moderation;
    await q(`UPDATE listings SET title = ?, description = ?, price = ?, category = ?, city = ?, condition = ?,
       photos = ?, search_text = ?, status = ?, updated_at = ?, attributes = ?, moderation = ?, moderation_note = ?, created_at = ?, district = ?, latitude = ?, longitude = ?, expires_at = ? WHERE id = ?`).run(
      v.title, v.description, v.price, v.category, v.city, v.condition, JSON.stringify(v.photos),
      listingSearchText(v), status, Date.now(), JSON.stringify(v.attributes), moderation, moderation === 'pending' ? '' : row.moderation_note, at ?? (republishing ? Date.now() : row.created_at), v.district, v.latitude, v.longitude, scheduled || republishing ? (at ?? Date.now()) + listingDays * 86400000 : row.expires_at, row.id,
    );
    if(contentChanged) await helper.review(v,row.id,user.id);
    await notifyListing(row.id);
    return { listing: await serialize(await getListing(row.id, user)) };
  });

  // Soft delete: existing chats about the listing stay readable.
  route('DELETE', '/api/listings/:id', async (ctx) => {
    const row = await getOwnListing(ctx.params.id, requireUser(ctx));
    if((await social.availability(row.id)).length) fail(409,'Сначала отмените действующие брони аренды');
    if(await q("SELECT 1 FROM deals WHERE listing_id=? AND status='reserved'").get(row.id)) fail(409,'Сначала отмените бронь в переписке');
    await q("UPDATE listings SET status = 'deleted', updated_at = ? WHERE id = ?").run(Date.now(), row.id);
    await q('DELETE FROM favorites WHERE listing_id = ?').run(row.id);
    return { ok: true };
  });

  route('POST', '/api/uploads', async (ctx) => {
    const user = requireUser(ctx);
    await limit(`upload:${user.id}`, 100, 3600_000);
    const clip=ctx.query.get('clip');
    if(clip) {
      const chat=ctx.query.get('scope')==='chat';
      if(clip!=='video' && !(chat && clip==='audio')) fail(400,'Недопустимый тип записи');
      await limit('clip:'+user.id,20,3600000);
      const bytes=await readBody(ctx.req,20*1024*1024);
      const {data,ext}=await encodeClip(bytes,clip==='video',fail);
      const name=crypto.randomBytes(16).toString('hex')+'.'+ext;
      await fs.promises.writeFile(path.join(uploadsDir,name),data);
      await q('INSERT INTO uploads (filename,user_id,created_at,private) VALUES (?,?,?,?)').run(name,user.id,Date.now(),Number(chat));
      return {url:'/uploads/'+name};
    }
    const data = await readBody(ctx.req, MAX_UPLOAD);
    if (!detectImage(data)) fail(415, 'Поддерживаются только JPEG, PNG и WebP');
    let normalized;
    try {
      normalized = await sharp(data, { limitInputPixels: 40000000, failOn: 'warning' })
        .rotate().resize({ width: 1920, height: 1920, fit: 'inside', withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
    } catch { fail(415, 'Фотография повреждена или превышает 40 мегапикселей'); }
    const filename = `${crypto.randomBytes(16).toString('hex')}.webp`;
    await fs.promises.writeFile(path.join(uploadsDir, filename), normalized);
    await q('INSERT INTO uploads (filename, user_id, created_at, private) VALUES (?, ?, ?, ?)').run(filename, user.id, Date.now(), ctx.query.get('scope') === 'chat' ? 1 : 0);
    return { url: `/uploads/${filename}` };
  }, { status: 201, rawBody: true });

  route('GET', '/api/favorites', async (ctx) => {
    const user = requireUser(ctx);
    const rows = await q(`${SELECT_LISTING} JOIN favorites fav ON fav.listing_id = l.id AND fav.user_id = ?
      WHERE l.status NOT IN ('deleted','scheduled') AND l.moderation = 'approved' AND EXISTS (SELECT 1 FROM users u WHERE u.id = l.user_id AND u.blocked = 0) ORDER BY fav.created_at DESC`).all(user.id, user.id);
    return { items: await Promise.all(rows.map(serialize)) };
  });
  route('PUT', '/api/favorites/:id', async (ctx) => {
    const user = requireUser(ctx);
    const row = await getListing(ctx.params.id, user);
    if ((await q('INSERT INTO favorites (user_id, listing_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').run(user.id, row.id, Date.now())).changes) await operations.recordFavorite(row.id,user.id);
    return { ok: true };
  });
  route('DELETE', '/api/favorites/:id', async (ctx) => {
    await q('DELETE FROM favorites WHERE user_id = ? AND listing_id = ?').run(requireUser(ctx).id, ctx.params.id);
    return { ok: true };
  });

  // --- chat ---
  route('POST', '/api/listings/:id/messages', async (ctx) => {
    const user = requireUser(ctx);
    const row = await getListing(ctx.params.id, user);
    if (await operations.isBlocked(user.id, row.user_id)) fail(403, 'Переписка недоступна');
    if (row.user_id === user.id) fail(400, 'Нельзя написать самому себе');
    let conv = await q('SELECT id FROM conversations WHERE listing_id = ? AND buyer_id = ?').get(row.id, user.id);
    if (!conv) {
      if (row.status !== 'active' || row.expires_at <= Date.now()) fail(400, 'Объявление уже неактивно');
      await q('INSERT INTO conversations (listing_id, buyer_id, seller_id, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (listing_id,buyer_id) DO NOTHING')
        .run(row.id, user.id, row.user_id, Date.now());
      conv = await q('SELECT id FROM conversations WHERE listing_id = ? AND buyer_id = ?').get(row.id, user.id);
    }
    try {
      await addMessage(conv.id, user.id, ctx.body.text, ctx.body.attachments || []);
    } catch (err) {
      // Do not leave an empty chat behind if the first message was rejected.
      await q('DELETE FROM conversations WHERE id = ? AND NOT EXISTS (SELECT 1 FROM messages WHERE conversation_id = ?)').run(conv.id, conv.id);
      throw err;
    }
    return { conversationId: conv.id };
  }, { status: 201 });

  route('GET', '/api/conversations', async (ctx) => {
    const user = requireUser(ctx);
    const rows = await q(`SELECT c.*, l.title, l.price, l.photos, l.status, l.category,
        other.id AS other_id, other.name AS other_name,
        (SELECT COALESCE(NULLIF(text,''),'Вложение') FROM messages WHERE conversation_id = c.id ORDER BY id DESC LIMIT 1) AS last_text,
        (SELECT COUNT(*) FROM messages WHERE conversation_id = c.id AND sender_id != ? AND read_at IS NULL) AS unread
      FROM conversations c
      JOIN listings l ON l.id = c.listing_id
      JOIN users other ON other.id = CASE WHEN c.buyer_id = ? THEN c.seller_id ELSE c.buyer_id END
      WHERE c.buyer_id = ? OR c.seller_id = ?
      ORDER BY c.updated_at DESC`).all(user.id, user.id, user.id, user.id);
    return {
      items: rows.map((r) => ({
        id: r.id, updatedAt: r.updated_at, lastText: r.last_text, unread: r.unread,
        other: { id: r.other_id, name: r.other_name },
        listing: { id: r.listing_id, title: r.title, price: r.price, status: r.status, category: r.category, photos: JSON.parse(r.photos) },
      })),
    };
  });

  async function getConversation(id, user) {
    const conv = await q('SELECT * FROM conversations WHERE id = ?').get(id);
    if (!conv || (conv.buyer_id !== user.id && conv.seller_id !== user.id)) fail(404, 'Диалог не найден');
    return conv;
  }

  route('GET', '/api/conversations/:id', async (ctx) => {
    const user = requireUser(ctx);
    const conv = await getConversation(ctx.params.id, user);
    const before = toInt(ctx.query.get('before')) || Number.MAX_SAFE_INTEGER;
    const messages = await q(`SELECT * FROM (SELECT id, sender_id, text, attachments, created_at, read_at FROM messages
      WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT 50) ORDER BY id`).all(conv.id, before);
    // Read receipts are explicit: polling a background tab must not read messages.
    const nextBefore = messages.length && await q('SELECT 1 FROM messages WHERE conversation_id = ? AND id < ?').get(conv.id, messages[0].id) ? messages[0].id : null;
    const listing = await q('SELECT id, title, price, status, category, photos, attributes FROM listings WHERE id = ?').get(conv.listing_id);
    listing.kind=JSON.parse(listing.attributes).kind || 'sale';
    delete listing.attributes;
    const otherId = conv.buyer_id === user.id ? conv.seller_id : conv.buyer_id;
    const {quotes,...activity}=await social.details(conv,user,otherId,messages);
    return {
      id: conv.id, nextBefore, isOwner:conv.seller_id===user.id, ...activity,
      unavailable:listing.kind==='rental' ? await social.availability(listing.id) : [],
      blockedByMe: Boolean(await q('SELECT 1 FROM user_blocks WHERE user_id=? AND blocked_id=?').get(user.id, otherId)),
      listing: { ...listing, photos: JSON.parse(listing.photos) },
      other: { id: otherId, name: (await q('SELECT name FROM users WHERE id = ?').get(otherId)).name },
      messages: messages.map((m) => ({ id: m.id, reply:quotes.get(m.id), senderId: m.sender_id, text: m.text, attachments: JSON.parse(m.attachments), readAt: m.read_at, createdAt: m.created_at, mine: m.sender_id === user.id })),
    };
  });

  route('POST', '/api/conversations/:id/read', async ctx => {
    const user = requireUser(ctx), conv = await getConversation(ctx.params.id, user);
    for (const id of Array.isArray(ctx.body.ids) ? ctx.body.ids.slice(0, 200) : []) {
      if (Number.isSafeInteger(id)) await q('UPDATE messages SET read_at = ? WHERE id = ? AND conversation_id = ? AND sender_id != ? AND read_at IS NULL').run(Date.now(), id, conv.id, user.id);
    }
    if (!await q('SELECT 1 FROM messages WHERE conversation_id=? AND sender_id!=? AND read_at IS NULL').get(conv.id,user.id)) {
      await q("UPDATE notifications SET read_at=? WHERE user_id=? AND conversation_id=? AND kind='message'").run(Date.now(),user.id,conv.id);
    }
    return { ok: true };
  });

  route('POST', '/api/conversations/:id/messages', async (ctx) => {
    const user = requireUser(ctx);
    const conv = await getConversation(ctx.params.id, user);
    const {replyTo}=ctx.body;
    if (replyTo!=null) await social.checkMessage(replyTo,conv.id);
    return await market.transaction(async ()=>{
      const id=await addMessage(conv.id,user.id,ctx.body.text,ctx.body.attachments || []);
      if(replyTo!=null) await q('INSERT INTO message_quotes VALUES (?,?)').run(id,replyTo);
      return {ok:true,id};
    });
  }, { status: 201 });

  // --- profiles and reviews ---
  route('GET', '/api/storefront', async ({query}) => {
    const shop = await q('SELECT user_id AS id FROM storefronts WHERE handle=?').get(query.get('handle') || '');
    if (!shop) fail(404, 'Витрина не найдена');
    return shop;
  });
  route('GET', '/api/users/:id', async ({ params, user }) => {
    if (!await q('SELECT 1 AS ok FROM users WHERE id = ?').get(params.id)) fail(404, 'Пользователь не найден');
    const reviews = await q(`SELECT r.id, r.rating, r.text, r.created_at, r.reply, r.deal_id, u.id AS author_id, u.name AS author_name
      FROM reviews r JOIN users u ON u.id = r.author_id
      WHERE r.seller_id = ? AND r.hidden=0 ORDER BY r.created_at DESC LIMIT 50`).all(params.id);
    return {
      user: await sellerSummary(params.id),
      stores:await q(`SELECT json_extract(attributes,'$.store') AS name,COUNT(*) AS total FROM listings
        WHERE user_id=? AND status='active' AND moderation='approved' AND expires_at>?
        AND json_extract(attributes,'$.store') IS NOT NULL
        AND EXISTS (SELECT 1 FROM users WHERE id=listings.user_id AND blocked=0)
        GROUP BY name ORDER BY name`).all(params.id,Date.now()),
      canReview: Boolean(user) && (await market.eligible(user.id,params.id)).length>0,
      deals: user ? await market.eligible(user.id,params.id) : [],
      following: Boolean(user && await q('SELECT 1 FROM seller_follows WHERE user_id=? AND seller_id=?').get(user.id,params.id)),
      reviews: reviews.map((r) => ({
        id: r.id, rating: r.rating, text: r.text, createdAt: r.created_at, reply:r.reply, dealId:r.deal_id,
        author: { id: r.author_id, name: r.author_name },
      })),
    };
  });

  route('POST', '/api/users/:id/reviews', async (ctx) => {
    const user = requireUser(ctx);
    const sellerId = Number(ctx.params.id);
    if (!await q('SELECT 1 AS ok FROM users WHERE id = ?').get(sellerId)) fail(404, 'Пользователь не найден');
    if (sellerId === user.id) fail(400, 'Нельзя оставить отзыв самому себе');
    const eligible=await market.eligible(user.id,sellerId);
    if(!eligible.length) fail(403,'Отзыв доступен после подтверждения сделки обеими сторонами');
    const dealId=Number(ctx.body.dealId)||eligible[0].id;
    if(!eligible.some(d=>d.id===dealId))fail(403,'Сделка не подтверждена');
    const rating = toInt(ctx.body.rating);
    const text = str(ctx.body.text);
    if (rating === null || rating < 1 || rating > 5) fail(400, 'Оценка: от 1 до 5');
    if (text.length > 1000) fail(400, 'Отзыв: не длиннее 1000 символов');
    await q(`INSERT INTO reviews (seller_id, author_id, rating, text, created_at, deal_id) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (seller_id, author_id) DO UPDATE SET rating = excluded.rating, text = excluded.text, created_at = excluded.created_at, deal_id=excluded.deal_id, reply=''`)
      .run(sellerId, user.id, rating, text, Date.now(), dealId);
    return { ok: true };
  }, { status: 201 });

  async function publishDue(now) {
    const due = await q(`SELECT l.id FROM listings l JOIN users u ON u.id=l.user_id
      WHERE l.status='scheduled' AND l.moderation='approved' AND u.blocked=0 AND l.created_at<=?
      ORDER BY l.created_at,l.id`).all(now);
    for (const {id} of due) await market.transaction(async () => {
      const result = await q(`UPDATE listings SET status='active',created_at=?,updated_at=?,expires_at=?
        WHERE id=? AND status='scheduled'`).run(now,now,now+listingDays*86400000,id);
      if (result.changes) await notifyListing(id);
    });
  }
  const operations = installOperations({ publishDue, route, q, db, fail, requireUser, getOwnListing, sendMail, baseUrl, dataDir, backupDir, listingDays, limit });
  const market = installMarket({service:async id=>await biz.detail(id),route,q,db,fail,requireUser,getListing,getOwnListing,getConversation,addMessage,operations,serialize,limit,listingDays});
  const biz=business({...shared,getOwnListing,getConversation,market});
  const social=installSocial({db,q,route,fail,requireUser,getConversation,operations,market,addMessage,limit});
  const notifyListing = async id => {await market.published(id);await notifyMatches(q,id);await biz.reward((await q('SELECT user_id FROM listings WHERE id=?').get(id)).user_id);};
  market.setPublisher(notifyListing);
  const features = installFeatures({ reward:biz.reward, route, q, db, fail, requireUser, publicUser, hashPassword, verifyPassword,
    startSession, limit, clientIp, sendMail, baseUrl, validatePhotos, validateVideo, serialize, getOwnListing, notifyListing, listingDays, market });

  // --- http plumbing ---
  function sendJson(res, status, data) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  }

  async function handleApi(req, res, url) {
    const origin = req.headers.origin;
    if (!['GET', 'HEAD'].includes(req.method) && origin) {
      let host = null;
      try { host = new URL(origin).host; } catch { /* malformed origin is rejected below */ }
      if (host !== req.headers.host) fail(403, 'Запрос с другого сайта отклонён');
    }
    const matches = routes.map((r) => ({ r, m: r.regex.exec(url.pathname) })).filter((x) => x.m);
    if (!matches.length) fail(404, 'Не найдено');
    const found = matches.find((x) => x.r.method === req.method);
    if (!found) fail(405, 'Метод не поддерживается');

    let body = {};
    if (!found.r.options.rawBody && !['GET', 'HEAD'].includes(req.method)) {
      const raw = await readBody(req, MAX_JSON);
      if (raw.length) {
        if (!(req.headers['content-type'] || '').startsWith('application/json')) fail(415, 'Ожидается JSON');
        try { body = JSON.parse(raw.toString('utf8')); } catch { fail(400, 'Некорректный JSON'); }
        if (typeof body !== 'object' || body === null || Array.isArray(body)) fail(400, 'Некорректный JSON');
      }
    }
    const params = Object.fromEntries(Object.entries(found.m.groups || {}).map(([k, v]) => [k, Number(v)]));
    if (abuseProtection) await abuse.guard({ req, body, user: await currentUser(req), ip: clientIp(req) });
    const data = await found.r.handler({ req, res, url, query: url.searchParams, params, body, user: await currentUser(req), catalogCities: CITIES });
    sendJson(res, found.r.options.status || 200, data);
  }

  function sendFile(req, res, file, cacheControl) {
    const stream = fs.createReadStream(file);
    stream.on('open', () => {
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
        'Cache-Control': cacheControl,
      });
      if (req.method === 'HEAD') { stream.destroy(); res.end(); } else stream.pipe(res);
    });
    stream.on('error', () => {
      if (res.headersSent) { res.destroy(); return; }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Не найдено');
    });
  }

  async function handleStatic(req, res, url) {
    if (!['GET', 'HEAD'].includes(req.method)) fail(405, 'Метод не поддерживается');
    if(await channel.seo(req,res,url)) return;
    if (url.pathname === '/vendor/exceljs.min.js') {
      return sendFile(req,res,path.join(PUBLIC_DIR,'../node_modules/exceljs/dist/exceljs.min.js'),'no-cache');
    }
    if (url.pathname.startsWith('/uploads/')) {
      const name = url.pathname.slice(9);
      if (!UPLOAD_NAME.test(name) && !CLIP_NAME.test(name)) fail(404, 'Не найдено');
      const upload = await q('SELECT * FROM uploads WHERE filename = ?').get(name);
      if (!upload) fail(404, 'Файл не найден');
      if (upload.private) {
        const user = await currentUser(req);
        if (!user || (upload.user_id !== user.id && !await q(`SELECT 1 FROM messages m JOIN conversations c ON c.id = m.conversation_id
          WHERE (c.buyer_id = ? OR c.seller_id = ?) AND EXISTS (SELECT 1 FROM json_each(m.attachments) WHERE value = ?)`).get(user.id, user.id, '/uploads/' + name))) fail(404, 'Файл не найден');
      }
      return sendFile(req, res, path.join(uploadsDir, name), upload.private ? 'private, no-store' : 'public, max-age=31536000, immutable');
    }
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const file = path.resolve(PUBLIC_DIR, rel);
    if (!file.startsWith(PUBLIC_DIR + path.sep) || rel.includes('\0')) fail(404, 'Не найдено');
    return sendFile(req, res, file, 'no-cache');
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Content-Security-Policy',
      "default-src 'self'; img-src 'self' data: blob: https://tile.openstreetmap.org; style-src 'self' 'unsafe-inline'; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; connect-src 'self' https://challenges.cloudflare.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
      else await handleStatic(req, res, url);
    } catch (err) {
      if (res.headersSent) { res.destroy(); return; }
      if (err.code === 'CAPTCHA_REQUIRED') return sendJson(res, 428, { error: err.message, code: err.code, siteKey: err.siteKey });
      if (err.code==='23505') return sendJson(res,409,{error:'Запись уже существует. Обновите страницу.'});
      if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message });
      if (err instanceof URIError || err.code === 'ERR_INVALID_URL') return sendJson(res, 400, { error: 'Некорректный адрес' });
      const requestId = await operations.recordError(req, err);
      sendJson(res, 500, { error: 'Ошибка сервера', requestId });
    }
  });

  return {
    server,
    db,
    maintenance: async (...args)=>{const result=await operations.run(...args);await channel.deliver();return result;},
    close: () => new Promise((resolve) => {
      server.close(async () => { await operations.wait().catch(() => {}); await db.close(); resolve(); });
      server.closeAllConnections();
    }),
  };
}
