'use strict';
const express = require('express');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const providerList = require('./payments').providers;
const { parseSizeList } = require('./sizes');
const APP_VERSION = '2.5';

/* ---------- config (all from environment) ---------- */
const env = process.env;
const cfg = {
  port: Number(env.PORT) || 3000,
  dbPath: require('./dbpath')(env.DB_PATH),
  businessName: env.BUSINESS_NAME || 'My Store',
  skuPrefix: (env.SKU_PREFIX || 'INV').replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'INV',
  // billing: charge per item marked sold (adding stock is free; an item counts once, the first time it is sold)
  ratePerLog: Number(env.RATE_PER_LOG ?? 1),
  monthlyCap: Number(env.MONTHLY_CAP ?? 0),         // 0 = no cap
  monthlyMinimum: Number(env.MONTHLY_MINIMUM ?? 0), // 0 = no minimum
  importRatePerLog: env.IMPORT_RATE_PER_LOG === undefined || env.IMPORT_RATE_PER_LOG === '' ? 0 : Number(env.IMPORT_RATE_PER_LOG), // rate for already-sold pairs brought in by CSV import (default free)
  prepayDiscount: env.PREPAY_DISCOUNT === undefined || env.PREPAY_DISCOUNT === '' ? 0.2 : Math.min(0.9, Math.max(0, Number(env.PREPAY_DISCOUNT))),
  labelWidthIn: Number(env.LABEL_WIDTH_IN) || 2.25,
  labelHeightIn: Number(env.LABEL_HEIGHT_IN) || 1.25,
  sessionDays: Number(env.SESSION_DAYS) || 14,
  secureCookie: env.COOKIE_SECURE === 'true',
  taxRate: Math.min(30, Math.max(0, Number(env.TAX_RATE) || 0)), // percent; the owner can change it under Account
  holdMinutes: Number(env.PAYMENT_HOLD_MINUTES) || 35,
};
const PROVIDERS = providerList(env);

fs.mkdirSync(path.dirname(cfg.dbPath), { recursive: true });
const db = new DatabaseSync(cfg.dbPath);
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','staff')),
  pass_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS usage_events (          -- 'add' rows number the codes; 'sale' rows (one per item, first time it is marked sold) are what is billed; never deleted
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sku TEXT NOT NULL UNIQUE,
  at TEXT NOT NULL,
  month TEXT NOT NULL,
  user_id INTEGER
);
CREATE TABLE IF NOT EXISTS items (
  sku TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  size TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  condition TEXT NOT NULL DEFAULT '',
  condition_note TEXT NOT NULL DEFAULT '',
  cost REAL NOT NULL,
  list_price REAL,
  status TEXT NOT NULL DEFAULT 'in_stock' CHECK (status IN ('in_stock','sold')),
  added_at TEXT NOT NULL,
  added_by INTEGER,
  sold_price REAL,
  fees REAL NOT NULL DEFAULT 0,
  sold_at TEXT,
  sold_by INTEGER
);
CREATE INDEX IF NOT EXISTS items_status ON items(status);
CREATE INDEX IF NOT EXISTS usage_month ON usage_events(month);
CREATE TABLE IF NOT EXISTS credit_grants (        -- prepaid sale credits, added by the app's operator with billing.js
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, qty INTEGER NOT NULL, note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS prepay_requests (      -- the owner tapped "Prepay"; the operator confirms payment and grants the credits
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, qty INTEGER NOT NULL, amount REAL NOT NULL, status TEXT NOT NULL DEFAULT 'open'
);
CREATE TABLE IF NOT EXISTS imports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  user_id INTEGER,
  filename TEXT NOT NULL DEFAULT '',
  hash TEXT NOT NULL,
  items INTEGER NOT NULL
);
`);
const productKey = (name, category, condition) => [name, category, condition].map(v => String(v ?? '').toLowerCase().replace(/\s+/g, ' ').trim()).join('|');
(function migrate() {
  const has = (t, c) => db.prepare(`PRAGMA table_info(${t})`).all().some(r => r.name === c);
  if (!has('usage_events', 'kind')) db.exec(`ALTER TABLE usage_events ADD COLUMN kind TEXT NOT NULL DEFAULT 'add'`);
  if (!has('usage_events', 'source')) db.exec(`ALTER TABLE usage_events ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'`);
  if (!has('items', 'txn_id')) db.exec(`ALTER TABLE items ADD COLUMN txn_id TEXT`);
  if (!has('usage_events', 'credit')) db.exec(`ALTER TABLE usage_events ADD COLUMN credit INTEGER NOT NULL DEFAULT 0`);
  if (!has('items', 'category')) db.exec(`ALTER TABLE items ADD COLUMN category TEXT NOT NULL DEFAULT ''`);
  if (!has('items', 'condition')) db.exec(`ALTER TABLE items ADD COLUMN condition TEXT NOT NULL DEFAULT ''`);
  if (!has('items', 'condition_note')) db.exec(`ALTER TABLE items ADD COLUMN condition_note TEXT NOT NULL DEFAULT ''`);
  if (!has('items', 'legacy_code')) db.exec(`ALTER TABLE items ADD COLUMN legacy_code TEXT`);
  db.exec(`CREATE INDEX IF NOT EXISTS items_legacy ON items(legacy_code)`);
  // Repair stock that was entered as one size box like "XS-2/M-3": split those units into the real sizes.
  {
    const rows = db.prepare("SELECT sku, name, category, condition, size FROM items WHERE status = 'in_stock' ORDER BY sku").all(), groups = new Map();
    for (const r of rows) { const list = parseSizeList(r.size); if (!list) continue; const k = productKey(r.name, r.category, r.condition) + '#' + r.size; if (!groups.has(k)) groups.set(k, { list, skus: [] }); groups.get(k).skus.push(r.sku); }
    const setSize = db.prepare('UPDATE items SET size = ? WHERE sku = ?');
    for (const g of groups.values()) {
      const total = g.list.reduce((t, x) => t + x.qty, 0);
      if (!total || g.skus.length % total) continue; // counts do not line up: leave it for a person to fix
      const plan = g.list.flatMap(x => Array(x.qty).fill(x.size));
      g.skus.forEach((sku, i) => setSize.run(plan[i % total], sku));
    }
  }
  if (!has('items', 'tender')) db.exec(`ALTER TABLE items ADD COLUMN tender TEXT NOT NULL DEFAULT ''`);
  if (!has('items', 'tax')) db.exec(`ALTER TABLE items ADD COLUMN tax REAL NOT NULL DEFAULT 0`);
  if (!has('items', 'hold_payment')) db.exec(`ALTER TABLE items ADD COLUMN hold_payment INTEGER`);
  if (!has('items', 'hold_until')) db.exec(`ALTER TABLE items ADD COLUMN hold_until TEXT`);
  if (!has('items', 'payment_id')) db.exec(`ALTER TABLE items ADD COLUMN payment_id INTEGER`);
  db.exec(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  db.exec(`CREATE TABLE IF NOT EXISTS payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT, provider TEXT NOT NULL, status TEXT NOT NULL, amount_cents INTEGER NOT NULL, tax_cents INTEGER NOT NULL DEFAULT 0, tax_rate REAL NOT NULL DEFAULT 0,
    external_id TEXT NOT NULL DEFAULT '', link_id TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '', lines TEXT NOT NULL, email TEXT NOT NULL DEFAULT '', user_id INTEGER,
    created_at TEXT NOT NULL, expires_at TEXT NOT NULL, paid_at TEXT, note TEXT NOT NULL DEFAULT '', refund_due_cents INTEGER NOT NULL DEFAULT 0, resolved INTEGER NOT NULL DEFAULT 0
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS payments_ext ON payments(external_id)`);
  if (!has('items', 'product')) db.exec(`ALTER TABLE items ADD COLUMN product TEXT`);
  db.exec(`CREATE INDEX IF NOT EXISTS items_product ON items(product)`);
  // One product per item. Units that share name, category and condition become one product (its code is the oldest unit's code),
  // so a hoodie added as 3 Medium and then 2 XS is one product with two sizes instead of five separate items.
  const loose = db.prepare('SELECT sku, name, category, condition FROM items WHERE product IS NULL ORDER BY added_at, sku').all();
  if (loose.length) {
    const first = new Map(), setP = db.prepare('UPDATE items SET product = ? WHERE sku = ?');
    for (const r of db.prepare('SELECT product, name, category, condition FROM items WHERE product IS NOT NULL ORDER BY added_at, sku').all()) { const k = productKey(r.name, r.category, r.condition); if (!first.has(k)) first.set(k, r.product); }
    db.exec('BEGIN');
    for (const r of loose) { const k = productKey(r.name, r.category, r.condition); if (!first.has(k)) first.set(k, r.sku); setP.run(first.get(k), r.sku); }
    db.exec('COMMIT');
  }
})();

/* ---------- helpers ---------- */
const now = () => new Date().toISOString();
// Billing periods settle on the 1st and the 15th: '2026-11-01' covers the 1st-14th, '2026-11-15' covers the 15th to month end. Server-local time (set TZ).
const monthOf = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getDate() < 15 ? '01' : '15'}`;
const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100;
const money = v => (v === null || v === undefined || v === '' ? NaN : Number(String(v).replace(/[$,\s]/g, '')));
const clean = (s, max) => String(s ?? '').trim().slice(0, max);

const getSetting = (k, d = '') => { const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(k); return r ? r.value : d; };
const setSetting = (k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, String(v));
const taxRate = () => { const v = getSetting('tax_rate', ''); const n = v === '' ? cfg.taxRate : Number(v); return Number.isFinite(n) ? Math.min(30, Math.max(0, n)) : 0; };
const taxOn = (price, rate) => round2(price * rate / 100);
const cents = v => Math.round(round2(v) * 100);

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 64);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}
function verifyPassword(pw, stored) {
  const [alg, saltHex, keyHex] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const key = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), 64);
  const want = Buffer.from(keyHex, 'hex');
  return key.length === want.length && crypto.timingSafeEqual(key, want);
}
const sha = t => crypto.createHash('sha256').update(t).digest('hex');

// Condition is New or Pre-owned (blank allowed for items entered before this existed). Accepts common synonyms from imports.
function normCondition(v) {
  const t = String(v ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (!t) return '';
  if (['new', 'brandnew', 'nib', 'deadstock', 'ds', 'newwithbox', 'newwithtags', 'nwt'].includes(t)) return 'New';
  if (['preowned', 'used', 'secondhand', 'worn', 'vnds', 'preloved', 'gentlyused', 'likenew'].includes(t)) return 'Pre-owned';
  return null; // unrecognised
}
function rowToItem(r) {
  return {
    sku: r.sku, name: r.name, size: r.size, category: r.category || '', condition: r.condition || '', conditionNote: r.condition_note || '', cost: r.cost, listPrice: r.list_price,
    product: r.product || r.sku, tender: r.tender || '', tax: r.tax || 0, held: !!(r.hold_payment && r.hold_until && r.hold_until > new Date().toISOString()), status: r.status, addedAt: r.added_at, soldPrice: r.sold_price, soldAt: r.sold_at, txnId: r.txn_id || '', legacyCode: r.legacy_code || '',
  };
}

const creditBalance = () => db.prepare('SELECT COALESCE((SELECT SUM(qty) FROM credit_grants), 0) - COALESCE((SELECT SUM(credit) FROM usage_events), 0) AS n').get().n;
function statementFor(month) {
  const rows = db.prepare("SELECT source, credit, COUNT(*) AS n FROM usage_events WHERE month = ? AND kind = 'sale' GROUP BY source, credit").all(month);
  const imported = rows.filter(r => r.source === 'import').reduce((t, r) => t + r.n, 0);
  const manual = rows.filter(r => r.source !== 'import').reduce((t, r) => t + r.n, 0);
  const credits = rows.filter(r => r.source !== 'import' && r.credit).reduce((t, r) => t + r.n, 0); // sales already paid for with prepaid credits
  const logs = manual + imported;
  const subtotal = round2((manual - credits) * cfg.ratePerLog + imported * cfg.importRatePerLog);
  let total = subtotal, note = '';
  if (cfg.monthlyCap > 0 && total > cfg.monthlyCap) { total = cfg.monthlyCap; note = 'Cap applied'; }
  if (cfg.monthlyMinimum > 0 && total < cfg.monthlyMinimum) { total = cfg.monthlyMinimum; note = 'Minimum applied'; }
  return { month, logs, manual, imported, credits, rate: cfg.ratePerLog, importRate: cfg.importRatePerLog, subtotal, cap: cfg.monthlyCap, minimum: cfg.monthlyMinimum, total: round2(total), note };
}

/* ---------- first-run owner account ---------- */
(function bootstrap() {
  if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0) return;
  const email = clean(env.ADMIN_EMAIL, 200).toLowerCase();
  let pw = env.ADMIN_PASSWORD;
  let generated = false;
  if (!pw) { pw = crypto.randomBytes(9).toString('base64url'); generated = true; }
  const owner = email || 'owner@example.com';
  db.prepare('INSERT INTO users (email, name, role, pass_hash, created_at) VALUES (?,?,?,?,?)')
    .run(owner, 'Owner', 'owner', hashPassword(pw), now());
  console.log(`Created owner account: ${owner}`);
  if (generated) console.log(`Temporary password (change it after signing in): ${pw}`);
})();

/* ---------- app ---------- */
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use('/api/import', express.json({ limit: '3mb' }));
app.use(express.json({ limit: '100kb', verify: (req, res, buf) => { if (req.url.startsWith('/api/webhooks/')) req.rawBody = buf; } }));
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(self)',
    'X-Built-By': 'someone who read the docs (github.com/revefelct)',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self'; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'",
  });
  next();
});
// CSRF guard: state-changing requests must be JSON (a cross-site form cannot send that) and same-origin when an Origin is present.
app.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (origin) { try { if (new URL(origin).host !== req.get('host')) return res.status(403).json({ error: 'Blocked cross-site request.' }); } catch { return res.status(403).json({ error: 'Bad origin.' }); } }
  if (!(req.get('content-type') || '').toLowerCase().startsWith('application/json')) return res.status(415).json({ error: 'Send JSON.' });
  next();
});

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) { const raw = p.slice(i + 1).trim(); let v = raw; try { v = decodeURIComponent(raw); } catch { /* keep the raw value */ } out[p.slice(0, i).trim()] = v; } });
  return out;
}
function startSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const exp = Date.now() + cfg.sessionDays * 864e5;
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?,?,?)').run(sha(token), userId, exp);
  const secure = cfg.secureCookie || req.secure ? '; Secure' : '';
  res.set('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${cfg.sessionDays * 86400}${secure}`);
}
function auth(req, res, next) {
  const ck = parseCookies(req), tok = ck.sid || ck.kz;
  if (!tok) return res.status(401).json({ error: 'Sign in required.' });
  const row = db.prepare(`SELECT u.id, u.email, u.name, u.role, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`).get(sha(tok));
  if (!row || row.expires_at < Date.now()) return res.status(401).json({ error: 'Session expired. Sign in again.' });
  req.user = { id: row.id, email: row.email, name: row.name, role: row.role };
  req.tokenHash = sha(tok);
  next();
}
const ownerOnly = (req, res, next) => (req.user.role === 'owner' ? next() : res.status(403).json({ error: 'Only the owner can do that.' }));

// simple login throttle: 8 failures per 10 minutes per IP+email
const fails = new Map();
const recent = key => (fails.get(key) || []).filter(t => Date.now() - t < 6e5);
function throttled(key, limit = 8) { const f = recent(key); if (f.length) fails.set(key, f); else fails.delete(key); return f.length >= limit; }
setInterval(() => { for (const k of fails.keys()) if (!recent(k).length) fails.delete(k); }, 6e4).unref();
// A password hash to check against when the email is unknown, so "no such user" takes as long as "wrong password".
const DUMMY_HASH = hashPassword('not-a-real-password');
function noteFail(key, ipKey) { for (const k of [key, ipKey]) fails.set(k, [...recent(k), Date.now()]); }

app.post('/api/login', (req, res) => {
  const email = clean(req.body.email, 200).toLowerCase(), pw = String(req.body.password ?? '');
  const key = `${req.ip}|${email}`, ipKey = `ip|${req.ip}`;
  if (throttled(key) || throttled(ipKey, 40)) return res.status(429).json({ error: 'Too many attempts. Wait a few minutes and try again.' });
  const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!verifyPassword(pw, u ? u.pass_hash : DUMMY_HASH) || !u) { noteFail(key, ipKey); return res.status(401).json({ error: 'Email or password is wrong.' }); }
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  startSession(req, res, u.id);
  res.json({ ok: true });
});
app.post('/api/logout', auth, (req, res) => {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.tokenHash);
  res.append('Set-Cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'); res.append('Set-Cookie', 'kz=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  res.json({ ok: true });
});
app.get('/api/me', auth, (req, res) => res.json({
  user: req.user,
  config: {
    businessName: cfg.businessName, skuPrefix: cfg.skuPrefix, labelWidthIn: cfg.labelWidthIn, labelHeightIn: cfg.labelHeightIn,
    version: APP_VERSION, taxRate: taxRate(), payments: Object.values(PROVIDERS).map(p => ({ id: p.id, label: p.label, live: p.live, webhook: p.hasWebhook })), billingGraceHours: graceHours(), ratePerLog: cfg.ratePerLog, importRatePerLog: cfg.importRatePerLog, monthlyCap: cfg.monthlyCap, monthlyMinimum: cfg.monthlyMinimum,
  },
}));
app.get('/api/public', (req, res) => res.json({ businessName: cfg.businessName }));

app.post('/api/password', auth, (req, res) => {
  const cur = String(req.body.current ?? ''), next = String(req.body.next ?? '');
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!verifyPassword(cur, u.pass_hash)) return res.status(400).json({ error: 'Current password is wrong.' });
  if (next.length < 8) return res.status(400).json({ error: 'New password needs at least 8 characters.' });
  db.prepare('UPDATE users SET pass_hash = ? WHERE id = ?').run(hashPassword(next), u.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(u.id, req.tokenHash);
  res.json({ ok: true });
});

/* ----- items ----- */
function findItem(code) {
  const c = String(code ?? '').trim();
  return db.prepare('SELECT * FROM items WHERE sku = ? COLLATE NOCASE').get(c) || db.prepare('SELECT * FROM items WHERE legacy_code = ? COLLATE NOCASE').get(c);
}
// An item that already exists (same name, category and condition) keeps its product code, so adding stock never creates a duplicate.
function productFor(name, category, condition) {
  const want = productKey(name, category, condition);
  for (const r of db.prepare('SELECT product, name, category, condition FROM items WHERE product IS NOT NULL GROUP BY product ORDER BY MIN(added_at), MIN(sku)').all()) if (productKey(r.name, r.category, r.condition) === want) return r.product;
  return null;
}
app.get('/api/items', auth, (req, res) => {
  res.json({ items: db.prepare('SELECT * FROM items ORDER BY added_at DESC, sku DESC').all().map(rowToItem) });
});

app.post('/api/items', auth, (req, res) => {
  const name = clean(req.body.name, 120), category = clean(req.body.category, 40);
  const condition = normCondition(req.body.condition), conditionNote = clean(req.body.conditionNote, 300);
  if (condition === null) return res.status(400).json({ error: 'Condition must be New or Pre-owned.' });
  const cost = money(req.body.cost);
  const listRaw = req.body.listPrice;
  const list = listRaw === null || listRaw === undefined || listRaw === '' ? null : money(listRaw);
  // sizes: [{size, qty}] for one item in several sizes; the old single size + qty still works
  const rawVariants = Array.isArray(req.body.variants) && req.body.variants.length ? req.body.variants : [{ size: req.body.size, qty: req.body.qty ?? 1 }];
  const merged = new Map();
  const expanded = [];
  for (const v of rawVariants) {
    // "XS-2/M-3" typed into one size box means 2 XS and 3 M. Read it that way instead of making one odd size.
    const list = parseSizeList(v && v.size), q0 = Math.floor(Number(v && v.qty === undefined ? 1 : v && v.qty));
    if (list) {
      const n = list.reduce((t, x) => t + x.qty, 0);
      if (q0 !== n && q0 !== 1) return res.status(400).json({ error: `“${clean(v.size, 40)}” already says ${n} items (${list.map(x => `${x.size} ×${x.qty}`).join(', ')}). Set the quantity to ${n}, or put each size on its own row.` });
      expanded.push(...list);
    } else expanded.push(v);
  }
  for (const v of expanded) {
    const size = clean(v && v.size, 20), qty = Math.floor(Number(v && v.qty === undefined ? 1 : v && v.qty));
    if (!(qty >= 1 && qty <= 100)) return res.status(400).json({ error: 'Quantity must be 1 to 100 for each size.' });
    const k = size.toLowerCase().replace(/\s+/g, ''); const m = merged.get(k);
    if (m) m.qty += qty; else merged.set(k, { size, qty });
  }
  const variants = [...merged.values()], total = variants.reduce((t, v) => t + v.qty, 0);
  if (!name) return res.status(400).json({ error: 'Enter the item name.' });
  if (!(cost >= 0)) return res.status(400).json({ error: 'Enter what you paid as a number.' });
  if (list !== null && !(list >= 0)) return res.status(400).json({ error: 'List price must be a number or empty.' });
  if (total > 200) return res.status(400).json({ error: 'Add up to 200 items at a time.' });
  const at = now(), mo = monthOf();
  const skus = [];
  let product = productFor(name, category, condition || '');
  db.exec('BEGIN');
  try {
    const insUse = db.prepare('INSERT INTO usage_events (sku, at, month, user_id) VALUES (?,?,?,?)');
    const insItem = db.prepare('INSERT INTO items (sku, name, size, category, condition, condition_note, cost, list_price, added_at, added_by, product) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
    for (const v of variants) for (let i = 0; i < v.qty; i++) {
      const tmp = `tmp-${crypto.randomUUID()}`;
      const id = Number(insUse.run(tmp, at, mo, req.user.id).lastInsertRowid);
      const sku = `${cfg.skuPrefix}-${String(id).padStart(4, '0')}`;
      db.prepare('UPDATE usage_events SET sku = ? WHERE id = ?').run(sku, id);
      if (!product) product = sku;
      insItem.run(sku, name, v.size, category, condition || '', conditionNote, round2(cost), list === null ? null : round2(list), at, req.user.id, product);
      skus.push(sku);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); console.error(e); return res.status(500).json({ error: 'Could not save. Nothing was added.' }); }
  const items = skus.map(s => rowToItem(db.prepare('SELECT * FROM items WHERE sku = ?').get(s)));
  res.status(201).json({ product, items });
});

app.patch('/api/items/:sku', auth, ownerOnly, (req, res) => {
  const it = db.prepare('SELECT * FROM items WHERE sku = ?').get(req.params.sku);
  if (!it) return res.status(404).json({ error: 'No item with that code.' });
  const name = clean(req.body.name ?? it.name, 120), size = clean(req.body.size ?? it.size, 20), category = clean(req.body.category ?? it.category, 40);
  const condition = req.body.condition === undefined ? it.condition : normCondition(req.body.condition), conditionNote = clean(req.body.conditionNote ?? it.condition_note, 300);
  if (condition === null) return res.status(400).json({ error: 'Condition must be New or Pre-owned.' });
  const cost = req.body.cost === undefined ? it.cost : money(req.body.cost);
  const lr = req.body.listPrice;
  const list = lr === undefined ? it.list_price : (lr === null || lr === '' ? null : money(lr));
  if (!name) return res.status(400).json({ error: 'Name can’t be empty.' });
  if (!(cost >= 0)) return res.status(400).json({ error: 'Cost must be a number.' });
  if (list !== null && !(list >= 0)) return res.status(400).json({ error: 'List price must be a number or empty.' });
  db.prepare('UPDATE items SET name=?, size=?, category=?, condition=?, condition_note=?, cost=?, list_price=? WHERE sku=?').run(name, size, category, condition || '', conditionNote, round2(cost), list === null ? null : round2(list), it.sku);
  // name, category and condition describe the product, so every size follows. Cost and list price follow only when asked (and never rewrite a sold item's cost).
  const prod = it.product || it.sku;
  db.prepare('UPDATE items SET name=?, category=?, condition=? WHERE product = ?').run(name, category, condition || '', prod);
  // renaming into another existing item merges the two, so one item never lives under two product codes
  const canon = productFor(name, category, condition || '') || prod, want = productKey(name, category, condition);
  for (const r of db.prepare('SELECT product, name, category, condition FROM items GROUP BY product').all()) if (r.product !== canon && productKey(r.name, r.category, r.condition) === want) db.prepare('UPDATE items SET product = ? WHERE product = ?').run(canon, r.product);
  const prodNow = canon;
  if (req.body.scope === 'product') db.prepare("UPDATE items SET cost=?, list_price=? WHERE product = ? AND status = 'in_stock'").run(round2(cost), list === null ? null : round2(list), prodNow);
  res.json({ item: rowToItem(db.prepare('SELECT * FROM items WHERE sku = ?').get(it.sku)), items: db.prepare('SELECT * FROM items WHERE product = ?').all(prodNow).map(rowToItem) });
});

app.delete('/api/items/:sku', auth, ownerOnly, (req, res) => {
  noteRefund(req.params.sku);
  const r = db.prepare('DELETE FROM items WHERE sku = ?').run(req.params.sku);
  if (r.changes) refundSale(req.params.sku);
  if (!r.changes) return res.status(404).json({ error: 'No item with that code.' });
  res.json({ ok: true }); // the usage log stays, so past bills do not change
});

// Mistakes and test data: a sale that is deleted or undone within the grace window (default 24 hours) is not billed.
// Older sales stay on the bill, so deleting items after the fact cannot erase what was owed.
const graceHours = () => (env.BILLING_GRACE_HOURS === undefined || env.BILLING_GRACE_HOURS === '' ? 24 : Math.max(0, Number(env.BILLING_GRACE_HOURS) || 0));
// A sale paid by card through Stripe or Square stays paid in their dashboard when you undo or delete it here. Note the money owed so it is never forgotten.
function noteRefund(sku) {
  const it = db.prepare("SELECT sold_price, tax, payment_id, status FROM items WHERE sku = ?").get(sku);
  if (it && it.status === 'sold' && it.payment_id) db.prepare('UPDATE payments SET refund_due_cents = refund_due_cents + ?, resolved = 0 WHERE id = ?').run(cents((it.sold_price || 0) + (it.tax || 0)), it.payment_id);
}
function refundSale(sku) {
  if (!(graceHours() > 0)) return;
  db.prepare("DELETE FROM usage_events WHERE sku = ? AND kind = 'sale' AND at >= ?").run('sale:' + sku, new Date(Date.now() - graceHours() * 3600e3).toISOString());
}
// Sells one or more items as a single customer purchase ("basket"). All or nothing: if any item is already sold, nothing changes.
function sellLines(lines, userId, opts = {}) {
  const txn = crypto.randomBytes(5).toString('hex'), at = now(), mo = monthOf();
  const rate = opts.taxRate === undefined ? taxRate() : opts.taxRate, tender = opts.tender || '', pid = opts.paymentId || null;
  // a unit being paid for by someone else's open card payment cannot be sold; a hold that ran out no longer counts
  const upd = db.prepare(`UPDATE items SET status='sold', sold_price=?, fees=0, sold_at=?, sold_by=?, txn_id=?, tender=?, tax=?, payment_id=?, hold_payment=NULL, hold_until=NULL WHERE sku=? AND status='in_stock' AND (hold_payment IS NULL OR hold_until < ? OR hold_payment = ?)`);
  const use = db.prepare(`INSERT OR IGNORE INTO usage_events (sku, at, month, user_id, source, kind, credit) VALUES (?,?,?,?, 'manual', 'sale', ?)`);
  db.exec('BEGIN');
  try {
    let balance = creditBalance();
    for (const l of lines) {
      if (!upd.run(round2(l.price), at, userId, txn, tender, taxOn(round2(l.price), rate), pid, l.sku, at, pid || -1).changes) { db.exec('ROLLBACK'); return { conflict: l.sku }; }
      // billed once per item: undoing and re-selling the same item does not charge again. A prepaid credit pays for it if one is left.
      const r = use.run('sale:' + l.sku, at, mo, userId, balance > 0 ? 1 : 0);
      if (r.changes && balance > 0) balance--;
    }
    db.exec('COMMIT');
  } catch (e) { try { db.exec('ROLLBACK'); } catch { /* already rolled back */ } throw e; }
  return { txn, items: lines.map(l => rowToItem(db.prepare('SELECT * FROM items WHERE sku = ?').get(l.sku))) };
}
const TENDERS = ['cash', 'card', 'other'];
app.post('/api/checkout', auth, (req, res) => {
  const raw = Array.isArray(req.body.lines) ? req.body.lines : null;
  if (!raw || !raw.length) return res.status(400).json({ error: 'Add at least one item.' });
  if (raw.length > 50) return res.status(400).json({ error: 'Up to 50 items per customer.' });
  const lines = [], seen = new Set();
  for (const l of raw) {
    const it = findItem(l && l.sku);
    if (!it) return res.status(404).json({ error: `No item with code ${clean(l && l.sku, 40)}.` });
    if (seen.has(it.sku)) return res.status(400).json({ error: 'The same item is in the basket twice.' });
    seen.add(it.sku);
    const price = money(l.price);
    if (!(price >= 0)) return res.status(400).json({ error: `Enter a price for ${it.name}.` });
    lines.push({ sku: it.sku, price });
  }
  const tender = req.body.tender === undefined || req.body.tender === '' ? '' : String(req.body.tender);
  if (tender && !TENDERS.includes(tender)) return res.status(400).json({ error: 'Pick cash, card or other.' });
  const r = sellLines(lines, req.user.id, { tender });
  if (r.conflict) return res.status(409).json({ error: 'One of those items is already sold or is being paid for.', sku: r.conflict, item: rowToItem(db.prepare('SELECT * FROM items WHERE sku = ?').get(r.conflict)) });
  res.json({ txn: r.txn, items: r.items });
});
app.post('/api/items/:sku/sell', auth, (req, res) => {
  const it = findItem(req.params.sku);
  if (!it) return res.status(404).json({ error: 'No item with that code.' });
  const price = money(req.body.price);
  if (!(price >= 0)) return res.status(400).json({ error: 'Enter the sale price.' });
  const tender = req.body.tender === undefined || req.body.tender === '' ? '' : String(req.body.tender);
  if (tender && !TENDERS.includes(tender)) return res.status(400).json({ error: 'Pick cash, card or other.' });
  const r = sellLines([{ sku: it.sku, price }], req.user.id, { tender });
  if (r.conflict) return res.status(409).json({ error: 'That item is already sold.', item: rowToItem(db.prepare('SELECT * FROM items WHERE sku = ?').get(it.sku)) });
  res.json({ item: r.items[0] });
});

// Bulk tools for the owner. Billing history is never touched, so deleting items or sales cannot change a past bill.
const bulkSkus = req => { const l = Array.isArray(req.body.skus) ? req.body.skus.map(x => String(x)).filter(Boolean) : null; return l && l.length ? [...new Set(l)].slice(0, 5000) : null; };
app.post('/api/items/bulk-delete', auth, ownerOnly, (req, res) => {
  const skus = bulkSkus(req); if (!skus) return res.status(400).json({ error: 'Select at least one item.' });
  const del = db.prepare('DELETE FROM items WHERE sku = ?'); let n = 0;
  db.exec('BEGIN');
  try { for (const k of skus) { noteRefund(k); const c = del.run(k).changes; n += c; if (c) refundSale(k); } db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  res.json({ deleted: n });
});
app.post('/api/items/bulk-unsell', auth, ownerOnly, (req, res) => {
  const skus = bulkSkus(req); if (!skus) return res.status(400).json({ error: 'Select at least one sold item.' });
  const up = db.prepare(`UPDATE items SET status='in_stock', sold_price=NULL, fees=0, sold_at=NULL, sold_by=NULL, txn_id=NULL, tender='', tax=0, payment_id=NULL WHERE sku=? AND status='sold'`), out = [];
  db.exec('BEGIN');
  try { for (const k of skus) { noteRefund(k); if (up.run(k).changes) { refundSale(k); out.push(rowToItem(db.prepare('SELECT * FROM items WHERE sku = ?').get(k))); } } db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  res.json({ items: out });
});

app.post('/api/items/:sku/unsell', auth, ownerOnly, (req, res) => {
  noteRefund(req.params.sku);
  const r = db.prepare(`UPDATE items SET status='in_stock', sold_price=NULL, fees=0, sold_at=NULL, sold_by=NULL, txn_id=NULL, tender='', tax=0, payment_id=NULL WHERE sku=? AND status='sold'`).run(req.params.sku);
  if (!r.changes) return res.status(409).json({ error: 'That item is not marked sold.' });
  refundSale(req.params.sku);
  res.json({ item: rowToItem(db.prepare('SELECT * FROM items WHERE sku = ?').get(req.params.sku)) });
});


/* ----- card payments (Stripe / Square checkout links) ----- */
// Flow: the basket is turned into a payment. Its units are held (nobody else can sell them), the provider gives a checkout link shown as a QR,
// and the sale is recorded only after the provider itself says it was paid. Cash and "card on my own terminal" are recorded straight away.
const publicUrl = req => (env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
const releaseHolds = pid => db.prepare('UPDATE items SET hold_payment = NULL, hold_until = NULL WHERE hold_payment = ?').run(pid);
const itemLabel = it => `${it.name}${it.size ? ' · ' + it.size : ''}`.slice(0, 120);
function paymentView(p) {
  const lines = JSON.parse(p.lines || '[]');
  return { id: p.id, provider: p.provider, status: p.status, amount: p.amount_cents / 100, tax: p.tax_cents / 100, url: p.url, email: p.email, note: p.note, createdAt: p.created_at, expiresAt: p.expires_at, paidAt: p.paid_at, refundDue: p.refund_due_cents / 100, skus: lines.map(l => l.sku) };
}
function finishPayment(p, status, note, extra = {}) {
  releaseHolds(p.id);
  db.prepare('UPDATE payments SET status = ?, note = ?, refund_due_cents = ?, paid_at = COALESCE(?, paid_at) WHERE id = ?').run(status, clean(note, 300), extra.refundDue ?? p.refund_due_cents, extra.paidAt || null, p.id);
}
// Asks the provider what happened and settles the payment. Safe to call any number of times, from polling or a webhook.
async function refreshPayment(id) {
  let p = db.prepare('SELECT * FROM payments WHERE id = ?').get(id);
  if (!p || p.status !== 'pending') return p;
  const prov = PROVIDERS[p.provider];
  if (!prov) return p;
  let st;
  try { st = await prov.status(p.external_id); } catch (e) { return p; } // provider unreachable: stay pending, try again later
  p = db.prepare('SELECT * FROM payments WHERE id = ?').get(id);
  if (p.status !== 'pending') return p;
  if (st.state === 'paid') {
    // only one caller gets to settle it
    if (!db.prepare("UPDATE payments SET status = 'settling' WHERE id = ? AND status = 'pending'").run(id).changes) return db.prepare('SELECT * FROM payments WHERE id = ?').get(id);
    const lines = JSON.parse(p.lines);
    if (st.paidCents < p.amount_cents) finishPayment(p, 'paid_unfulfilled', `Provider reports ${(st.paidCents / 100).toFixed(2)} paid but ${(p.amount_cents / 100).toFixed(2)} was due. Check ${prov.label} and refund or collect the difference. The items were NOT marked sold.`, { refundDue: st.paidCents, paidAt: now() });
    else {
      const r = sellLines(lines.map(l => ({ sku: l.sku, price: l.price })), p.user_id, { tender: p.provider, paymentId: p.id, taxRate: p.tax_rate });
      if (r.conflict) finishPayment(p, 'paid_unfulfilled', `The customer paid, but ${r.conflict} could not be sold (it was already sold or deleted). Refund this payment in ${prov.label}.`, { refundDue: st.paidCents, paidAt: now() });
      else finishPayment(p, 'paid', '', { paidAt: now() });
    }
  } else if (st.state === 'expired' || st.state === 'canceled') finishPayment(p, st.state === 'expired' ? 'expired' : 'canceled', st.state === 'expired' ? 'The payment link expired before it was paid.' : 'Canceled.');
  else if (p.expires_at < now()) { try { await prov.cancel(p.external_id, p.link_id); } catch { /* best effort */ } finishPayment(p, 'expired', 'The payment link expired before it was paid.'); }
  return db.prepare('SELECT * FROM payments WHERE id = ?').get(id);
}
app.post('/api/payments', auth, async (req, res) => {
  const prov = PROVIDERS[String(req.body.provider || '')] || (Object.values(PROVIDERS).length === 1 ? Object.values(PROVIDERS)[0] : null);
  if (!prov) return res.status(400).json({ error: Object.keys(PROVIDERS).length ? 'Pick Stripe or Square.' : 'Card payments are not set up yet. See Account.' });
  const raw = Array.isArray(req.body.lines) ? req.body.lines : null;
  if (!raw || !raw.length) return res.status(400).json({ error: 'Add at least one item.' });
  if (raw.length > 50) return res.status(400).json({ error: 'Up to 50 items per customer.' });
  const email = clean(req.body.email, 120); if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'That email address does not look right.' });
  const lines = [], seen = new Set(), rate = taxRate();
  for (const l of raw) {
    const it = findItem(l && l.sku);
    if (!it) return res.status(404).json({ error: `No item with code ${clean(l && l.sku, 40)}.` });
    if (seen.has(it.sku)) return res.status(400).json({ error: 'The same item is in the basket twice.' });
    seen.add(it.sku);
    const price = money(l.price);
    if (!(price > 0)) return res.status(400).json({ error: `Enter a price above $0 for ${it.name}. Free items can’t go through card payment.` });
    lines.push({ sku: it.sku, price: round2(price), cents: cents(price), tax: taxOn(round2(price), rate), name: itemLabel(it) });
  }
  const taxCents = lines.reduce((t, l) => t + cents(l.tax), 0), amount = lines.reduce((t, l) => t + l.cents, 0) + taxCents;
  const at = now(), expires = new Date(Date.now() + cfg.holdMinutes * 60e3).toISOString();
  let pid;
  db.exec('BEGIN');
  try {
    pid = Number(db.prepare("INSERT INTO payments (provider, status, amount_cents, tax_cents, tax_rate, lines, email, user_id, created_at, expires_at) VALUES (?, 'creating', ?, ?, ?, ?, ?, ?, ?, ?)").run(prov.id, amount, taxCents, rate, JSON.stringify(lines.map(l => ({ sku: l.sku, price: l.price }))), email, req.user.id, at, expires).lastInsertRowid);
    const hold = db.prepare("UPDATE items SET hold_payment = ?, hold_until = ? WHERE sku = ? AND status = 'in_stock' AND (hold_payment IS NULL OR hold_until < ?)");
    for (const l of lines) if (!hold.run(pid, expires, l.sku, at).changes) { db.exec('ROLLBACK'); const it = db.prepare('SELECT * FROM items WHERE sku = ?').get(l.sku); return res.status(409).json({ error: it && it.status === 'sold' ? 'One of those items is already sold.' : 'One of those items is being paid for by another customer.', sku: l.sku, item: rowToItem(it) }); }
    db.exec('COMMIT');
  } catch (e) { try { db.exec('ROLLBACK'); } catch { /* done */ } console.error(e); return res.status(500).json({ error: 'Could not start the payment. Nothing was charged.' }); }
  try {
    const out = await prov.create({ paymentId: pid, lines, taxCents, email, successUrl: `${publicUrl(req)}/paid`, cancelUrl: `${publicUrl(req)}/pay-cancelled`, expiresAtMs: Date.now() + Math.max(cfg.holdMinutes, 31) * 60e3 });
    db.prepare("UPDATE payments SET status = 'pending', external_id = ?, url = ?, link_id = ? WHERE id = ?").run(out.externalId, out.url, out.linkId || '', pid);
  } catch (e) {
    releaseHolds(pid); db.prepare("UPDATE payments SET status = 'failed', note = ? WHERE id = ?").run(clean(e.message, 300), pid);
    return res.status(502).json({ error: `${prov.label} could not create the payment: ${clean(e.message, 160)} Nothing was charged.` });
  }
  res.status(201).json({ payment: paymentView(db.prepare('SELECT * FROM payments WHERE id = ?').get(pid)) });
});
app.get('/api/payments/pending', auth, (req, res) => res.json({ payments: db.prepare("SELECT * FROM payments WHERE status = 'pending' AND user_id = ? ORDER BY id DESC LIMIT 5").all(req.user.id).map(paymentView) }));
app.get('/api/payments/attention', auth, ownerOnly, (req, res) => res.json({ payments: db.prepare("SELECT * FROM payments WHERE resolved = 0 AND (refund_due_cents > 0 OR status = 'paid_unfulfilled') ORDER BY id DESC LIMIT 50").all().map(paymentView) }));
app.get('/api/payments/:id', auth, async (req, res) => {
  const p0 = db.prepare('SELECT * FROM payments WHERE id = ?').get(req.params.id);
  if (!p0) return res.status(404).json({ error: 'No such payment.' });
  const p = await refreshPayment(p0.id);
  const items = p.status === 'paid' ? JSON.parse(p.lines).map(l => rowToItem(db.prepare('SELECT * FROM items WHERE sku = ?').get(l.sku))).filter(Boolean) : [];
  res.json({ payment: paymentView(p), items });
});
app.delete('/api/payments/:id', auth, async (req, res) => {
  const p = db.prepare('SELECT * FROM payments WHERE id = ?').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'No such payment.' });
  if (p.status === 'pending') {
    const prov = PROVIDERS[p.provider];
    try { if (prov) await prov.cancel(p.external_id, p.link_id); } catch { /* best effort */ }
    const after = await refreshPayment(p.id); // the customer may have paid a moment ago: then it is a sale, not a cancel
    if (after.status === 'pending') finishPayment(after, 'canceled', 'Canceled at the register.');
  }
  res.json({ payment: paymentView(db.prepare('SELECT * FROM payments WHERE id = ?').get(p.id)) });
});
app.post('/api/payments/:id/resolve', auth, ownerOnly, (req, res) => {
  if (!db.prepare('UPDATE payments SET resolved = 1 WHERE id = ?').run(req.params.id).changes) return res.status(404).json({ error: 'No such payment.' });
  res.json({ ok: true });
});
// Webhooks only say "look at payment X". The status always comes from asking the provider, so a forged call cannot mark anything paid.
app.post('/api/webhooks/:provider', async (req, res) => {
  const prov = PROVIDERS[req.params.provider];
  if (!prov || !req.rawBody) return res.status(404).json({ ok: false });
  let ext;
  try { ext = prov.verifyWebhook(req.rawBody, req.headers, `${publicUrl(req)}/api/webhooks/${prov.id}`); } catch (e) { return res.status(400).json({ error: 'Rejected.' }); }
  if (ext) { const p = db.prepare('SELECT id FROM payments WHERE provider = ? AND external_id = ?').get(prov.id, ext); if (p) await refreshPayment(p.id); }
  res.json({ ok: true });
});
app.get('/paid', (req, res) => res.type('html').send('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payment received</title><body style="font:18px system-ui;display:grid;place-items:center;min-height:90vh;text-align:center"><div><h1>Thank you!</h1><p>Your payment went through. You can close this page.</p></div>'));
app.get('/pay-cancelled', (req, res) => res.type('html').send('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payment cancelled</title><body style="font:18px system-ui;display:grid;place-items:center;min-height:90vh;text-align:center"><div><h1>Payment cancelled</h1><p>You were not charged. You can close this page.</p></div>'));
app.patch('/api/settings', auth, ownerOnly, (req, res) => {
  if (req.body.taxRate !== undefined) { const r = Number(String(req.body.taxRate).replace('%', '')); if (!(r >= 0 && r <= 30)) return res.status(400).json({ error: 'Sales tax must be between 0 and 30 percent.' }); setSetting('tax_rate', r); }
  res.json({ taxRate: taxRate() });
});

/* ----- bulk import (from another app's CSV) ----- */
const MAX_IMPORT_ITEMS = 2000;
app.post('/api/import', auth, ownerOnly, (req, res) => {
  const rows = Array.isArray(req.body.rows) ? req.body.rows : null;
  if (!rows || !rows.length) return res.status(400).json({ error: 'No rows to import.' });
  if (rows.length > MAX_IMPORT_ITEMS) return res.status(400).json({ error: `Import up to ${MAX_IMPORT_ITEMS} rows at a time. Split the file and import it in parts.` });
  const includeSold = req.body.includeSold !== false;
  const seenLegacy = new Set();
  const plan = [], errors = [], dupes = [];
  let skippedSold = 0, legacyDropped = 0;
  rows.forEach((r, idx) => {
    const line = Number.isInteger(r.line) ? r.line : idx + 2;
    const name = clean(r.name, 120), size = clean(r.size, 20), category = clean(r.category, 40), legacy = clean(r.legacyCode, 60);
    const condRaw = r.condition === undefined || r.condition === '' ? '' : normCondition(r.condition); const conditionNote = clean(r.conditionNote, 300);
    const cost = money(r.cost);
    const lr = r.listPrice;
    const list = lr === null || lr === undefined || lr === '' ? null : money(lr);
    let qty = r.qty === undefined || r.qty === null || r.qty === '' ? 1 : Math.floor(Number(r.qty));
    const sold = r.status === 'sold';
    const soldPrice = sold ? money(r.soldPrice) : null;
    if (!name) return errors.push({ line, error: 'No item name.' });
    if (!(cost >= 0)) return errors.push({ line, error: 'What you paid is missing or not a number.' });
    if (list !== null && !(list >= 0)) return errors.push({ line, error: 'List price is not a number.' });
    if (!(qty >= 1 && qty <= 100)) return errors.push({ line, error: 'Quantity must be 1 to 100.' });
    if (sold && !(soldPrice >= 0)) return errors.push({ line, error: 'Marked sold but the sale price is missing.' });
    if (sold && !includeSold) { skippedSold += qty; return; }
    let keepLegacy = legacy;
    if (legacy && qty > 1) { keepLegacy = ''; legacyDropped++; } // one old code can't point at several pairs
    if (keepLegacy) {
      const key = legacy.toLowerCase();
      if (seenLegacy.has(key) || db.prepare('SELECT 1 FROM items WHERE legacy_code = ? COLLATE NOCASE').get(legacy)) return dupes.push({ line, code: legacy });
      seenLegacy.add(key);
    }
    let boughtAt = null;
    if (r.boughtAt) { const d = new Date(r.boughtAt); if (!isNaN(d) && d <= new Date(Date.now() + 864e5)) boughtAt = d.toISOString(); }
    let soldAt = null;
    if (sold) { const d = r.soldAt ? new Date(r.soldAt) : null; soldAt = d && !isNaN(d) && d <= new Date(Date.now() + 864e5) ? d.toISOString() : now(); }
    plan.push({ name, size, category, condition: condRaw || '', conditionNote, cost: round2(cost), list: list === null ? null : round2(list), qty, legacy: keepLegacy || null, sold, soldPrice: sold ? round2(soldPrice) : null, soldAt, boughtAt });
  });
  const total = plan.reduce((t, p) => t + p.qty, 0);
  if (total > MAX_IMPORT_ITEMS) return res.status(400).json({ error: `That expands to ${total} items. The limit is ${MAX_IMPORT_ITEMS} per import. Split the file.` });
  const inStock = plan.filter(p => !p.sold).reduce((t, p) => t + p.qty, 0);
  const summary = {
    pairs: total, inStock, sold: total - inStock, skippedSold, legacyDropped, errors, duplicates: dupes,
    importRate: cfg.importRatePerLog, estimatedCharge: round2((total - inStock) * cfg.importRatePerLog),
  };
  const hash = crypto.createHash('sha256').update(JSON.stringify([includeSold, rows.map(r => [clean(r.name, 120), clean(r.size, 20), clean(r.category, 40), String(r.condition ?? ''), String(r.conditionNote ?? ''), String(r.cost ?? ''), String(r.listPrice ?? ''), String(r.qty ?? ''), r.status === 'sold' ? 1 : 0, String(r.soldPrice ?? ''), String(r.soldAt ?? ''), String(r.boughtAt ?? ''), clean(r.legacyCode, 60)])])).digest('hex');
  const prior = db.prepare('SELECT at, filename FROM imports WHERE hash = ?').get(hash);
  if (req.body.dryRun) return res.json({ dryRun: true, summary, alreadyImported: prior ? { at: prior.at, filename: prior.filename } : null });
  if (errors.length && !req.body.skipErrors) return res.status(400).json({ error: `${errors.length} row${errors.length === 1 ? ' needs' : 's need'} fixing first.`, summary });
  if (!total) return res.status(400).json({ error: 'Nothing to import after skipping problem rows.', summary });
  if (prior && !req.body.force) return res.status(409).json({ error: 'This exact file was already imported.', alreadyImported: { at: prior.at, filename: prior.filename }, summary });
  const at = now(), mo = monthOf(), skus = [];
  db.exec('BEGIN');
  try {
    const insUse = db.prepare(`INSERT INTO usage_events (sku, at, month, user_id, source, kind) VALUES (?,?,?,?, 'import', 'add')`);
    const insItem = db.prepare('INSERT INTO items (sku, name, size, category, condition, condition_note, cost, list_price, status, added_at, added_by, sold_price, fees, sold_at, sold_by, legacy_code, product) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    for (const p of plan) for (let i = 0; i < p.qty; i++) {
      const id = Number(insUse.run(`tmp-${crypto.randomUUID()}`, at, mo, req.user.id).lastInsertRowid);
      const sku = `${cfg.skuPrefix}-${String(id).padStart(4, '0')}`;
      db.prepare('UPDATE usage_events SET sku = ? WHERE id = ?').run(sku, id);
      const prod = productFor(p.name, p.category, p.condition) || sku;
      insItem.run(sku, p.name, p.size, p.category, p.condition, p.conditionNote, p.cost, p.list, p.sold ? 'sold' : 'in_stock', p.boughtAt || at, req.user.id, p.soldPrice, 0, p.soldAt, p.sold ? req.user.id : null, p.legacy, prod);
      if (p.sold) db.prepare(`INSERT OR IGNORE INTO usage_events (sku, at, month, user_id, source, kind) VALUES (?,?,?,?, 'import', 'sale')`).run('sale:' + sku, at, mo, req.user.id);
      skus.push(sku);
    }
    db.prepare('INSERT INTO imports (at, user_id, filename, hash, items) VALUES (?,?,?,?,?)').run(at, req.user.id, clean(req.body.filename, 200), hash, skus.length);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); console.error(e); return res.status(500).json({ error: 'Import failed. Nothing was added.' }); }
  res.status(201).json({ imported: skus.length, inStock, skus, summary });
});

/* ----- usage + billing ----- */
app.get('/api/usage', auth, ownerOnly, (req, res) => {
  const months = db.prepare('SELECT month FROM usage_events WHERE kind = ? GROUP BY month ORDER BY month DESC LIMIT 24').all('sale').map(r => r.month);
  const cur = monthOf();
  if (!months.includes(cur)) months.unshift(cur);
  const inStock = db.prepare("SELECT COUNT(*) AS n FROM items WHERE status = 'in_stock'").get().n;
  const balance = creditBalance();
  const uncovered = Math.max(0, inStock - balance); // in-stock items not already paid for by credits
  const full = round2(uncovered * cfg.ratePerLog), prepay = round2(full * (1 - cfg.prepayDiscount));
  const open = openRequest();
  res.json({ statements: months.map(statementFor), current: cur, pipeline: { inStock, credits: balance, uncovered, rate: cfg.ratePerLog, full, discount: cfg.prepayDiscount, prepay, save: round2(full - prepay), open } });
});
// The owner's request is only recorded here; the operator sees it with `node billing.js status` and adds credits once paid.
const openRequest = () => db.prepare("SELECT id, at, qty, amount FROM prepay_requests WHERE status = 'open' ORDER BY id DESC LIMIT 1").get() || null;
app.post('/api/prepay-request', auth, ownerOnly, (req, res) => {
  const inStock = db.prepare("SELECT COUNT(*) AS n FROM items WHERE status = 'in_stock'").get().n;
  const qty = Math.max(0, inStock - creditBalance());
  if (!qty) return res.status(400).json({ error: 'Nothing to prepay: every item in stock is already covered.' });
  const amount = round2(qty * cfg.ratePerLog * (1 - cfg.prepayDiscount)), full = round2(qty * cfg.ratePerLog);
  db.prepare("UPDATE prepay_requests SET status = 'replaced' WHERE status = 'open'").run();
  const id = Number(db.prepare('INSERT INTO prepay_requests (at, qty, amount) VALUES (?,?,?)').run(now(), qty, amount).lastInsertRowid);
  res.status(201).json({ request: { id, at: now(), qty, amount } });
});
app.delete('/api/prepay-request', auth, ownerOnly, (req, res) => {
  const open = openRequest();
  if (!open) return res.status(404).json({ error: 'There is no open request to cancel.' });
  db.prepare("UPDATE prepay_requests SET status = 'cancelled' WHERE id = ?").run(open.id);
  res.json({ ok: true });
});
app.get('/api/usage/:month/logs.csv', auth, ownerOnly, (req, res) => {
  if (!/^\d{4}-\d{2}(-(01|15))?$/.test(req.params.month)) return res.status(400).json({ error: 'Bad billing period.' });
  const rows = db.prepare(`SELECT substr(e.sku, 6) AS sku, e.at, e.source, i.name, i.size FROM usage_events e LEFT JOIN items i ON i.sku = substr(e.sku, 6) WHERE e.month = ? AND e.kind = 'sale' ORDER BY e.id`).all(req.params.month);
  const st = statementFor(req.params.month);
  const lines = [csvLine(['code', 'sold_logged_at', 'source', 'item', 'size']), ...rows.map(r => csvLine([r.sku, r.at, r.source, r.name ?? '(deleted)', r.size ?? ''])),
    '', csvLine(['sales', st.logs]), csvLine(['sales_marked_in_app', st.manual]), csvLine(['sales_from_import', st.imported]), csvLine(['rate_per_sale', st.rate]), csvLine(['import_rate_per_sale', st.importRate]), csvLine(['total_due', st.total.toFixed(2)])];
  sendCsv(res, `usage-${req.params.month}.csv`, lines);
});

/* ----- team ----- */
app.get('/api/users', auth, ownerOnly, (req, res) => res.json({ users: db.prepare('SELECT id, email, name, role FROM users ORDER BY id').all() }));
app.post('/api/users', auth, ownerOnly, (req, res) => {
  const email = clean(req.body.email, 200).toLowerCase(), name = clean(req.body.name, 80), pw = String(req.body.password ?? '');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid email.' });
  if (!name) return res.status(400).json({ error: 'Enter a name.' });
  if (pw.length < 8) return res.status(400).json({ error: 'Password needs at least 8 characters.' });
  try { db.prepare('INSERT INTO users (email, name, role, pass_hash, created_at) VALUES (?,?,?,?,?)').run(email, name, 'staff', hashPassword(pw), now()); }
  catch { return res.status(409).json({ error: 'That email already has an account.' }); }
  res.status(201).json({ ok: true });
});
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
app.patch('/api/users/:id', auth, ownerOnly, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(req.params.id));
  if (!u) return res.status(404).json({ error: 'No such user.' });
  const name = req.body.name === undefined ? u.name : clean(req.body.name, 80);
  const email = req.body.email === undefined ? u.email : clean(req.body.email, 200).toLowerCase();
  if (!name) return res.status(400).json({ error: 'Enter a name.' });
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Enter a valid email.' });
  try { db.prepare('UPDATE users SET name = ?, email = ? WHERE id = ?').run(name, email, u.id); }
  catch { return res.status(409).json({ error: 'That email already has an account.' }); }
  res.json({ ok: true, user: { id: u.id, name, email, role: u.role } });
});
app.delete('/api/users/:id', auth, ownerOnly, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(req.params.id));
  if (!u) return res.status(404).json({ error: 'No such user.' });
  if (u.role === 'owner') return res.status(400).json({ error: 'The owner account can’t be removed.' });
  db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
  res.json({ ok: true });
});

/* ----- exports + backup ----- */
function csvLine(a) { return a.map(v => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s; // stop spreadsheets running imported text as a formula
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(','); }
function sendCsv(res, filename, lines) {
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${filename}"` });
  res.send(lines.join('\n') + '\n');
}
app.get('/api/export.csv', auth, ownerOnly, (req, res) => {
  const head = ['code', 'previous_code', 'item', 'category', 'condition', 'condition_note', 'size', 'paid', 'list_price', 'status', 'sold_price', 'profit', 'sold_on', 'added_on', 'product_code', 'tender', 'sales_tax'];
  const rows = db.prepare('SELECT * FROM items ORDER BY sku').all().map(r => csvLine([
    r.sku, r.legacy_code ?? '', r.name, r.category ?? '', r.condition ?? '', r.condition_note ?? '', r.size, r.cost, r.list_price ?? '', r.status === 'sold' ? 'sold' : 'in stock', r.sold_price ?? '',
    r.status === 'sold' ? round2(r.sold_price - r.cost).toFixed(2) : '',
    r.sold_at ? r.sold_at.slice(0, 10) : '', r.added_at.slice(0, 10), r.product || r.sku, r.status === 'sold' ? r.tender || '' : '', r.status === 'sold' ? (r.tax || 0).toFixed(2) : '',
  ]));
  sendCsv(res, `inventory-${new Date().toISOString().slice(0, 10)}.csv`, [csvLine(head), ...rows]);
});
app.get('/api/backup', auth, ownerOnly, (req, res) => {
  const tmp = path.join(os.tmpdir(), `inventory-backup-${crypto.randomUUID()}.db`);
  try { db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`); } catch (e) { console.error(e); return res.status(500).json({ error: 'Backup failed.' }); }
  res.download(tmp, `inventory-backup-${new Date().toISOString().slice(0, 10)}.db`, () => fs.rm(tmp, { force: true }, () => {}));
});

app.get('/healthz', (req, res) => res.type('text').send(`ok v${APP_VERSION}`));
// Pages, scripts and styles are re-checked on every load (cheap 304 via ETag) so a redeploy never mixes old and new files in a browser.
// Images and fonts under /brand can be cached.
app.use(express.static(path.join(__dirname, 'public'), {
  index: 'index.html',
  setHeaders(res, file) {
    res.setHeader('Cache-Control', /[\\/]brand[\\/]/.test(file) ? 'public, max-age=86400' : 'no-cache');
  },
}));
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
app.use((err, req, res, next) => { console.error(err); res.status(err.status || 500).json({ error: err.status === 400 ? 'Bad request.' : 'Something went wrong.' }); });

module.exports = { app, cfg, db };
if (require.main === module) {
  app.listen(cfg.port, () => console.log(`${cfg.businessName} running on http://localhost:${cfg.port}`));
}
