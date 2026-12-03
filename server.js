// Tesla App (Render package) - plain Node.js, no framework.
// Serves the single-page frontend in public/ and a small JSON API backed by
// data/db.json. No live card payment and no live trading anywhere in this app:
// orders, stock/token requests, investments and subscriptions are requests
// saved in the dashboard, and payment is by the manual methods shown at
// checkout (bank transfer, crypto, gift card). The debit-card panel states
// plainly that no live card payment is processed on the page.
//
// Email verification: a 6-digit code is generated server-side, stored only
// as a hash, expires in 15 minutes, 5 attempts max, 45-second resend
// cooldown. The code is emailed ONLY when an email sender is configured
// (see README): SendGrid (SENDGRID_API_KEY, preferred on Render, HTTPS
// API, sends to any email once the sender is verified as a SendGrid
// Single Sender) is tried first, then Resend (RESEND_API_KEY, test mode
// only delivers to the account owner's email), then SMTP (SMTP_* env
// vars) as a fallback. Without any of them it is generated but NOT
// emailed and NOT returned, except through the dev/admin route
// GET /api/auth/dev-code, which works only when ALLOW_DEV_CODE=true
// (local use only, never on Render). No email sending is ever faked: if
// no sender is configured, or sending fails, the API says so plainly.
//
// Admin email alerts: the same sender (SendGrid first, Resend second,
// SMTP last) emails the admin alert recipient whenever a customer order
// or request is saved (car/energy orders, stock/token
// requests, investments, Super Plus subscriptions, donations, energy
// requests, Family Support requests). Alerts are fire-and-forget and
// never change the customer's response.
//
// NEON_DATABASE_URL: preferred database for production. DATABASE_URL
// remains a compatibility fallback (including the older Render Postgres).
// When either is set, Postgres is the source of truth: tables are created
// on startup, any data/db.json rows are migrated in once, and every
// save is written to Postgres. When it is unset (local dev), storage
// is data/db.json exactly as before. The server must never crash
// when both database variables are unset, or when Postgres cannot be reached —
// in that case it logs a warning and falls back to db.json.
const ADMIN_EMAIL = 'robertschmitt587@gmail.com'; // Admin-panel login identity; do not change when changing alert recipients.
const SIGNUP_ALERT_EMAIL = 'teslamotoroffical@gmail.com'; // Recipient for new customer registration alerts.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT || '8080', 10);
const HOST = '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const RECEIPTS_DIR = path.join(DATA_DIR, 'receipts');
const ALLOW_DEV_CODE = process.env.ALLOW_DEV_CODE === 'true';
const MAX_RECEIPT_BYTES = 8 * 1024 * 1024;
const CODE_TTL_MS = 15 * 60 * 1000;
const RESEND_COOLDOWN_MS = 45 * 1000;

if (ALLOW_DEV_CODE) console.log('[tesla-app] WARNING: ALLOW_DEV_CODE=true - verification codes are visible via /api/auth/dev-code. Never enable this in production.');

// ---- Catalog (single source of truth: public/data.js, extracted from the Muse Tesla App) ----
function loadCatalog() {
  const raw = fs.readFileSync(path.join(PUBLIC_DIR, 'data.js'), 'utf8');
  const jsonText = raw.replace(/^window\.TESLA_DATA\s*=\s*/, '').replace(/;\s*$/, '');
  return JSON.parse(jsonText);
}
const CATALOG = loadCatalog();
const MODELS = CATALOG.MODELS;
const PLANS = CATALOG.INVESTMENT_PLANS;
const ENERGY_PRODUCTS = CATALOG.ENERGY_PRODUCTS || [];
function findEnergy(id) { return ENERGY_PRODUCTS.find((p) => p.id === id); }
function findModel(id) { return MODELS.find((m) => m.id === id); }
function findTrim(model, trimName) { return model && model.trims.find((t) => t.name === trimName); }
function downPaymentFor(price) { return Math.round(price * 0.3); }
function downPaymentBreakdown(price, strategy) {
  const downPayment = downPaymentFor(price);
  const balanceAfterDownPayment = price - downPayment;
  let dueNow = downPayment, instalments = null;
  if (strategy === 'split_instalments') {
    const base = Math.floor(downPayment / 3);
    const remainder = downPayment - base * 3;
    instalments = [0, 1, 2].map((i) => base + (i < remainder ? 1 : 0));
    dueNow = instalments[0];
  } else if (strategy === 'smaller_initial') {
    dueNow = Math.round(price * 0.1);
  }
  return { downPayment, dueNow, remainingDownPayment: downPayment - dueNow, balanceAfterDownPayment, totalStillToPay: price - dueNow, instalments };
}
const money = (n) => '$' + Number(n).toLocaleString('en-US');

// ---- JSON file store ----
function emptyDb() {
  return { users: [], verifications: [], verifiedEmails: [], sessions: [], orders: [], stockRequests: [], investments: [], subscriptions: [], settings: {}, donations: [], savedCars: [], receipts: [], energyRequests: [], familySupportRequests: [] };
}
function loadDb() {
  try {
    if (fs.existsSync(DB_FILE)) return Object.assign(emptyDb(), JSON.parse(fs.readFileSync(DB_FILE, 'utf8')));
  } catch (e) { console.error('[tesla-app] could not read db.json, starting empty:', e.message); }
  return emptyDb();
}
let db = loadDb();

// ---- Postgres store (Neon preferred; DATABASE_URL fallback) ----
// The API handlers below keep working against the in-memory `db`
// object and call saveDb(). When Postgres is active, saveDb() also
// upserts the whole snapshot into Postgres (serialised through a
// queue, so concurrent saves cannot interleave mid-write). On
// startup initStore() creates the tables, loads Postgres rows into
// memory, and migrates any data/db.json rows that are not already
// there — so the JSON file is the one-time seed, Postgres is the
// source of truth after that.
let pool = null;
let usePg = false;
let pgSaveQueue = Promise.resolve();
const num = (v) => (v === null || v === undefined ? null : Number(v));
const iso = (v) => (v ? new Date(v).toISOString() : null);
const jsonOrNull = (v) => (v === null || v === undefined ? null : JSON.stringify(v));
const PG_SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
  phone TEXT NOT NULL DEFAULT '', password_hash TEXT NOT NULL, salt TEXT NOT NULL,
  email_verified BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS verifications (
  email TEXT PRIMARY KEY, code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
  last_sent_at TIMESTAMPTZ NOT NULL, send_status TEXT NOT NULL DEFAULT '',
  send_detail TEXT NOT NULL DEFAULT '', dev_code TEXT
);
CREATE TABLE IF NOT EXISTS verified_emails (email TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, model_id TEXT NOT NULL,
  model_name TEXT NOT NULL, trim TEXT NOT NULL, price NUMERIC NOT NULL,
  original_price NUMERIC, preorder BOOLEAN NOT NULL DEFAULT FALSE,
  payment_method TEXT NOT NULL DEFAULT '', payment_reference TEXT NOT NULL DEFAULT '',
  billing_name TEXT NOT NULL DEFAULT '', delivery_address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '', down_payment_strategy TEXT NOT NULL DEFAULT 'full_upfront',
  down_payment NUMERIC NOT NULL DEFAULT 0, down_payment_due_now NUMERIC NOT NULL DEFAULT 0,
  down_payment_remaining NUMERIC NOT NULL DEFAULT 0,
  balance_after_down_payment NUMERIC NOT NULL DEFAULT 0,
  instalments JSONB, status TEXT NOT NULL DEFAULT '', receipt JSONB,
  created_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS stock_requests (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, symbol TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'stock', amount NUMERIC NOT NULL DEFAULT 0,
  price_at_request NUMERIC, created_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS investments (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, plan_id TEXT NOT NULL,
  plan_name TEXT NOT NULL, amount NUMERIC NOT NULL DEFAULT 0,
  duration TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, period TEXT NOT NULL,
  price NUMERIC NOT NULL DEFAULT 0, payment_method TEXT NOT NULL DEFAULT '',
  payment_reference TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '',
  receipt JSONB, created_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  user_id TEXT PRIMARY KEY, security_guard BOOLEAN NOT NULL DEFAULT FALSE,
  two_fa BOOLEAN NOT NULL DEFAULT FALSE, sign_in_method TEXT NOT NULL DEFAULT 'password',
  updated_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS donations (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, cause TEXT NOT NULL,
  amount NUMERIC NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS saved_cars (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, model_id TEXT NOT NULL,
  model_name TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS receipts (
  id TEXT NOT NULL, kind TEXT NOT NULL, filename TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT '', size_bytes INTEGER NOT NULL DEFAULT 0,
  uploaded_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (id, kind, filename)
);
CREATE TABLE IF NOT EXISTS energy_requests (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, product TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '', system_size TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS family_support_requests (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, parent_name TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
  children_count INTEGER NOT NULL DEFAULT 1, children_ages TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT '',
  id_type TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Received', approved_amount NUMERIC,
  created_at TIMESTAMPTZ NOT NULL
);`;
function fromPgUser(r) { return { id: r.id, name: r.name, email: r.email, phone: r.phone || '', passwordHash: r.password_hash, salt: r.salt, emailVerified: !!r.email_verified, createdAt: iso(r.created_at) }; }
function fromPgOrder(r) { return { id: r.id, modelId: r.model_id, modelName: r.model_name, trim: r.trim, price: num(r.price), originalPrice: num(r.original_price), preorder: !!r.preorder, paymentMethod: r.payment_method || '', paymentReference: r.payment_reference || '', billingName: r.billing_name || '', deliveryAddress: r.delivery_address || '', phone: r.phone || '', downPaymentStrategy: r.down_payment_strategy || 'full_upfront', downPayment: num(r.down_payment), downPaymentDueNow: num(r.down_payment_due_now), downPaymentRemaining: num(r.down_payment_remaining), balanceAfterDownPayment: num(r.balance_after_down_payment), instalments: r.instalments || null, status: r.status || '', receipt: r.receipt || null, userId: r.user_id, createdAt: iso(r.created_at) }; }
async function loadFromPg() {
  const out = emptyDb();
  const q = async (sql) => (await pool.query(sql)).rows;
  out.users = (await q('SELECT * FROM users')).map(fromPgUser);
  out.verifications = (await q('SELECT * FROM verifications')).map((r) => ({ email: r.email, codeHash: r.code_hash, expiresAt: iso(r.expires_at), attempts: r.attempts, lastSentAt: iso(r.last_sent_at), sendStatus: r.send_status || '', sendDetail: r.send_detail || '', devCode: r.dev_code || undefined }));
  out.verifiedEmails = (await q('SELECT email FROM verified_emails')).map((r) => r.email);
  out.sessions = (await q('SELECT * FROM sessions')).map((r) => ({ token: r.token, userId: r.user_id, expiresAt: iso(r.expires_at) }));
  out.orders = (await q('SELECT * FROM orders')).map(fromPgOrder);
  out.stockRequests = (await q('SELECT * FROM stock_requests')).map((r) => ({ id: r.id, symbol: r.symbol, kind: r.kind || 'stock', amount: num(r.amount), priceAtRequest: num(r.price_at_request), userId: r.user_id, createdAt: iso(r.created_at) }));
  out.investments = (await q('SELECT * FROM investments')).map((r) => ({ id: r.id, planId: r.plan_id, planName: r.plan_name, amount: num(r.amount), duration: r.duration || '', userId: r.user_id, createdAt: iso(r.created_at) }));
  out.subscriptions = (await q('SELECT * FROM subscriptions')).map((r) => ({ id: r.id, period: r.period, price: num(r.price), paymentMethod: r.payment_method || '', paymentReference: r.payment_reference || '', status: r.status || '', receipt: r.receipt || null, userId: r.user_id, createdAt: iso(r.created_at) }));
  for (const r of await q('SELECT * FROM settings')) out.settings[r.user_id] = { securityGuard: !!r.security_guard, twoFA: !!r.two_fa, signInMethod: r.sign_in_method || 'password', updatedAt: iso(r.updated_at) };
  out.donations = (await q('SELECT * FROM donations')).map((r) => ({ id: r.id, cause: r.cause, amount: num(r.amount), note: r.note || '', userId: r.user_id, createdAt: iso(r.created_at) }));
  out.savedCars = (await q('SELECT * FROM saved_cars')).map((r) => ({ id: r.id, modelId: r.model_id, modelName: r.model_name, userId: r.user_id, createdAt: iso(r.created_at) }));
  out.receipts = (await q('SELECT * FROM receipts')).map((r) => ({ id: r.id, kind: r.kind, filename: r.filename, mimeType: r.mime_type || '', sizeBytes: r.size_bytes, uploadedAt: iso(r.uploaded_at) }));
  out.energyRequests = (await q('SELECT * FROM energy_requests')).map((r) => ({ id: r.id, product: r.product, name: r.name || '', phone: r.phone || '', address: r.address || '', systemSize: r.system_size || '', notes: r.notes || '', userId: r.user_id, createdAt: iso(r.created_at) }));
  out.familySupportRequests = (await q('SELECT * FROM family_support_requests')).map((r) => ({ id: r.id, parentName: r.parent_name || '', email: r.email || '', phone: r.phone || '', childrenCount: r.children_count == null ? 1 : Number(r.children_count), childrenAges: r.children_ages || '', city: r.city || '', state: r.state || '', idType: r.id_type || '', notes: r.notes || '', status: r.status || 'Received', approvedAmount: num(r.approved_amount), userId: r.user_id, createdAt: iso(r.created_at) }));
  return out;
}
async function writePgSnapshot(client) {
  // Upsert every row. Rows are never deleted by the app (verifications
  // are replaced per email, which the email PK upsert covers), so an
  // upsert-only write keeps Postgres in sync with memory.
  for (const u of db.users) await client.query(
    `INSERT INTO users (id, name, email, phone, password_hash, salt, email_verified, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, email=EXCLUDED.email, phone=EXCLUDED.phone,
       password_hash=EXCLUDED.password_hash, salt=EXCLUDED.salt, email_verified=EXCLUDED.email_verified,
       created_at=EXCLUDED.created_at`,
    [u.id, u.name, u.email, u.phone || '', u.passwordHash, u.salt, !!u.emailVerified, u.createdAt]);
  for (const v of db.verifications) await client.query(
    `INSERT INTO verifications (email, code_hash, expires_at, attempts, last_sent_at, send_status, send_detail, dev_code)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (email) DO UPDATE SET code_hash=EXCLUDED.code_hash, expires_at=EXCLUDED.expires_at,
       attempts=EXCLUDED.attempts, last_sent_at=EXCLUDED.last_sent_at, send_status=EXCLUDED.send_status,
       send_detail=EXCLUDED.send_detail, dev_code=EXCLUDED.dev_code`,
    [v.email, v.codeHash, v.expiresAt, v.attempts, v.lastSentAt, v.sendStatus || '', v.sendDetail || '', v.devCode || null]);
  for (const email of db.verifiedEmails) await client.query('INSERT INTO verified_emails (email) VALUES ($1) ON CONFLICT (email) DO NOTHING', [email]);
  for (const s of db.sessions) await client.query(
    `INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,$3)
     ON CONFLICT (token) DO UPDATE SET user_id=EXCLUDED.user_id, expires_at=EXCLUDED.expires_at`,
    [s.token, s.userId, s.expiresAt]);
  for (const o of db.orders) await client.query(
    `INSERT INTO orders (id, user_id, model_id, model_name, trim, price, original_price, preorder,
       payment_method, payment_reference, billing_name, delivery_address, phone,
       down_payment_strategy, down_payment, down_payment_due_now, down_payment_remaining,
       balance_after_down_payment, instalments, status, receipt, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
     ON CONFLICT (id) DO UPDATE SET user_id=EXCLUDED.user_id, model_id=EXCLUDED.model_id,
       model_name=EXCLUDED.model_name, trim=EXCLUDED.trim, price=EXCLUDED.price,
       original_price=EXCLUDED.original_price, preorder=EXCLUDED.preorder,
       payment_method=EXCLUDED.payment_method, payment_reference=EXCLUDED.payment_reference,
       billing_name=EXCLUDED.billing_name, delivery_address=EXCLUDED.delivery_address,
       phone=EXCLUDED.phone, down_payment_strategy=EXCLUDED.down_payment_strategy,
       down_payment=EXCLUDED.down_payment, down_payment_due_now=EXCLUDED.down_payment_due_now,
       down_payment_remaining=EXCLUDED.down_payment_remaining,
       balance_after_down_payment=EXCLUDED.balance_after_down_payment,
       instalments=EXCLUDED.instalments, status=EXCLUDED.status, receipt=EXCLUDED.receipt,
       created_at=EXCLUDED.created_at`,
    [o.id, o.userId, o.modelId, o.modelName, o.trim, o.price, o.originalPrice, !!o.preorder,
     o.paymentMethod || '', o.paymentReference || '', o.billingName || '', o.deliveryAddress || '',
     o.phone || '', o.downPaymentStrategy || 'full_upfront', o.downPayment, o.downPaymentDueNow,
     o.downPaymentRemaining, o.balanceAfterDownPayment, jsonOrNull(o.instalments),
     o.status || '', jsonOrNull(o.receipt), o.createdAt]);
  for (const s of db.stockRequests) await client.query(
    `INSERT INTO stock_requests (id, user_id, symbol, kind, amount, price_at_request, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (id) DO UPDATE SET user_id=EXCLUDED.user_id, symbol=EXCLUDED.symbol,
       kind=EXCLUDED.kind, amount=EXCLUDED.amount, price_at_request=EXCLUDED.price_at_request,
       created_at=EXCLUDED.created_at`,
    [s.id, s.userId, s.symbol, s.kind || 'stock', s.amount, s.priceAtRequest, s.createdAt]);
  for (const v of db.investments) await client.query(
    `INSERT INTO investments (id, user_id, plan_id, plan_name, amount, duration, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (id) DO UPDATE SET user_id=EXCLUDED.user_id, plan_id=EXCLUDED.plan_id,
       plan_name=EXCLUDED.plan_name, amount=EXCLUDED.amount, duration=EXCLUDED.duration,
       created_at=EXCLUDED.created_at`,
    [v.id, v.userId, v.planId, v.planName, v.amount, v.duration || '', v.createdAt]);
  for (const s of db.subscriptions) await client.query(
    `INSERT INTO subscriptions (id, user_id, period, price, payment_method, payment_reference, status, receipt, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (id) DO UPDATE SET user_id=EXCLUDED.user_id, period=EXCLUDED.period,
       price=EXCLUDED.price, payment_method=EXCLUDED.payment_method,
       payment_reference=EXCLUDED.payment_reference, status=EXCLUDED.status,
       receipt=EXCLUDED.receipt, created_at=EXCLUDED.created_at`,
    [s.id, s.userId, s.period, s.price, s.paymentMethod || '', s.paymentReference || '',
     s.status || '', jsonOrNull(s.receipt), s.createdAt]);
  for (const [userId, s] of Object.entries(db.settings)) await client.query(
    `INSERT INTO settings (user_id, security_guard, two_fa, sign_in_method, updated_at)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (user_id) DO UPDATE SET security_guard=EXCLUDED.security_guard,
       two_fa=EXCLUDED.two_fa, sign_in_method=EXCLUDED.sign_in_method,
       updated_at=EXCLUDED.updated_at`,
    [userId, !!s.securityGuard, !!s.twoFA, s.signInMethod || 'password', s.updatedAt || null]);
  for (const d of db.donations) await client.query(
    `INSERT INTO donations (id, user_id, cause, amount, note, created_at)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (id) DO UPDATE SET user_id=EXCLUDED.user_id, cause=EXCLUDED.cause,
       amount=EXCLUDED.amount, note=EXCLUDED.note, created_at=EXCLUDED.created_at`,
    [d.id, d.userId, d.cause, d.amount, d.note || '', d.createdAt]);
  for (const c of db.savedCars) await client.query(
    `INSERT INTO saved_cars (id, user_id, model_id, model_name, created_at)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (id) DO UPDATE SET user_id=EXCLUDED.user_id, model_id=EXCLUDED.model_id,
       model_name=EXCLUDED.model_name, created_at=EXCLUDED.created_at`,
    [c.id, c.userId, c.modelId, c.modelName, c.createdAt]);
  for (const r of db.receipts) await client.query(
    `INSERT INTO receipts (id, kind, filename, mime_type, size_bytes, uploaded_at)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (id, kind, filename) DO UPDATE SET mime_type=EXCLUDED.mime_type,
       size_bytes=EXCLUDED.size_bytes, uploaded_at=EXCLUDED.uploaded_at`,
    [r.id, r.kind, r.filename, r.mimeType || '', r.sizeBytes || 0, r.uploadedAt]);
  for (const e of db.energyRequests || []) await client.query(
    `INSERT INTO energy_requests (id, user_id, product, name, phone, address, system_size, notes, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (id) DO UPDATE SET user_id=EXCLUDED.user_id, product=EXCLUDED.product,
       name=EXCLUDED.name, phone=EXCLUDED.phone, address=EXCLUDED.address,
       system_size=EXCLUDED.system_size, notes=EXCLUDED.notes, created_at=EXCLUDED.created_at`,
    [e.id, e.userId, e.product, e.name || '', e.phone || '', e.address || '', e.systemSize || '', e.notes || '', e.createdAt]);
  for (const f of db.familySupportRequests || []) await client.query(
    `INSERT INTO family_support_requests (id, user_id, parent_name, email, phone, children_count, children_ages, city, state, id_type, notes, status, approved_amount, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     ON CONFLICT (id) DO UPDATE SET user_id=EXCLUDED.user_id, parent_name=EXCLUDED.parent_name,
       email=EXCLUDED.email, phone=EXCLUDED.phone, children_count=EXCLUDED.children_count,
       children_ages=EXCLUDED.children_ages, city=EXCLUDED.city, state=EXCLUDED.state,
       id_type=EXCLUDED.id_type, notes=EXCLUDED.notes, status=EXCLUDED.status,
       approved_amount=EXCLUDED.approved_amount, created_at=EXCLUDED.created_at`,
    [f.id, f.userId, f.parentName || '', f.email || '', f.phone || '', f.childrenCount || 1, f.childrenAges || '', f.city || '', f.state || '', f.idType || '', f.notes || '', f.status || 'Received', (f.approvedAmount == null ? null : f.approvedAmount), f.createdAt]);
}
async function initStore() {
  const databaseUrl = process.env.NEON_DATABASE_URL || process.env.DATABASE_URL;
  if (!databaseUrl) { console.log('[tesla-app] No NEON_DATABASE_URL or DATABASE_URL — using data/db.json.'); return; }
  let pg;
  try { pg = require('pg'); } catch (e) { console.error('[tesla-app] pg is not installed, falling back to data/db.json:', e.message); return; }
  const { Pool } = pg;
  // Render Postgres requires SSL.
  pool = new Pool({ connectionString: databaseUrl, ssl: { rejectUnauthorized: false }, max: 5 });
  try {
    // Create only the tables that do not exist yet, one statement at
    // a time, so a restart never re-runs CREATE TABLE against live
    // tables (and a failure to create a table is attributable).
    const existing = new Set((await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'")).rows.map((r) => r.table_name));
    for (const stmt of PG_SCHEMA.split(/;\s*(?=CREATE TABLE)/).map((s) => s.trim()).filter(Boolean)) {
      const m = stmt.match(/CREATE TABLE IF NOT EXISTS (\w+)/i);
      if (m && existing.has(m[1])) continue;
      await pool.query(stmt);
    }
    // Defensive: add the approved-amount column if the table was created
    // before this column existed (e.g. a deploy that already ran).
    await pool.query('ALTER TABLE family_support_requests ADD COLUMN IF NOT EXISTS approved_amount NUMERIC');
    const pgDb = await loadFromPg();
    // Merge: Postgres rows win; any data/db.json row not already in
    // Postgres is migrated in (one-time seed).
    const merged = emptyDb();
    const byId = (arr) => new Set(arr.map((x) => x.id));
    merged.users = pgDb.users.concat(db.users.filter((u) => !byId(pgDb.users).has(u.id) && !pgDb.users.some((p) => p.email === u.email)));
    merged.verifications = pgDb.verifications.concat(db.verifications.filter((v) => !pgDb.verifications.some((p) => p.email === v.email)));
    merged.verifiedEmails = Array.from(new Set([...pgDb.verifiedEmails, ...db.verifiedEmails]));
    merged.sessions = pgDb.sessions.concat(db.sessions.filter((s) => !pgDb.sessions.some((p) => p.token === s.token)));
    merged.orders = pgDb.orders.concat(db.orders.filter((o) => !byId(pgDb.orders).has(o.id)));
    merged.stockRequests = pgDb.stockRequests.concat(db.stockRequests.filter((s) => !byId(pgDb.stockRequests).has(s.id)));
    merged.investments = pgDb.investments.concat(db.investments.filter((v) => !byId(pgDb.investments).has(v.id)));
    merged.subscriptions = pgDb.subscriptions.concat(db.subscriptions.filter((s) => !byId(pgDb.subscriptions).has(s.id)));
    merged.settings = Object.assign({}, db.settings, pgDb.settings);
    merged.donations = pgDb.donations.concat(db.donations.filter((d) => !byId(pgDb.donations).has(d.id)));
    merged.savedCars = pgDb.savedCars.concat(db.savedCars.filter((c) => !byId(pgDb.savedCars).has(c.id)));
    merged.receipts = pgDb.receipts.concat(db.receipts.filter((r) => !pgDb.receipts.some((p) => p.id === r.id && p.kind === r.kind && p.filename === r.filename)));
    merged.energyRequests = (pgDb.energyRequests || []).concat((db.energyRequests || []).filter((e) => !(pgDb.energyRequests || []).some((p) => p.id === e.id)));
    merged.familySupportRequests = (pgDb.familySupportRequests || []).concat((db.familySupportRequests || []).filter((f) => !(pgDb.familySupportRequests || []).some((p) => p.id === f.id)));
    const migrated = merged.users.length - pgDb.users.length + merged.orders.length - pgDb.orders.length
      + merged.stockRequests.length - pgDb.stockRequests.length + merged.investments.length - pgDb.investments.length
      + merged.subscriptions.length - pgDb.subscriptions.length + merged.donations.length - pgDb.donations.length
      + merged.savedCars.length - pgDb.savedCars.length
      + merged.energyRequests.length - (pgDb.energyRequests || []).length
      + merged.familySupportRequests.length - (pgDb.familySupportRequests || []).length;
    db = merged;
    usePg = true;
    await saveDb();
    console.log('[tesla-app] Postgres connected — storage is Postgres' + (migrated > 0 ? ' (migrated ' + migrated + ' rows from data/db.json)' : '') + '.');
  } catch (e) {
    console.error('[tesla-app] Postgres unavailable, falling back to data/db.json:', e.message);
    pool = null; usePg = false;
  }
}
function saveDb() {
  if (!usePg) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
    return Promise.resolve();
  }
  // Serialise Postgres writes so a later save never overwrites an
  // earlier one mid-flight.
  pgSaveQueue = pgSaveQueue.then(async () => {
    const client = await pool.connect();
    try { await client.query('BEGIN'); await writePgSnapshot(client); await client.query('COMMIT'); }
    catch (e) { try { await client.query('ROLLBACK'); } catch (_) { /* ignore */ } console.error('[tesla-app] Postgres save failed:', e.message); throw e; }
    finally { client.release(); }
  }).catch((e) => { console.error('[tesla-app] Postgres save failed:', e.message); });
  return pgSaveQueue;
}
function uid(prefix) { return prefix + '-' + crypto.randomBytes(4).toString('hex').toUpperCase(); }
function hashCode(code) { return crypto.createHash('sha256').update(String(code)).digest('hex'); }
function hashPassword(password, salt) { return crypto.scryptSync(password, salt, 64).toString('hex'); }
function publicUser(u) { return u ? { id: u.id, name: u.name, email: u.email, phone: u.phone || '', emailVerified: !!u.emailVerified, createdAt: u.createdAt } : null; }
function authUser(req) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return null;
  const s = db.sessions.find((x) => x.token === token && new Date(x.expiresAt).getTime() > Date.now());
  if (!s) return null;
  return db.users.find((u) => u.id === s.userId) || null;
}

// ---- HTTP helpers ----
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > (limit || 2 * 1024 * 1024)) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(new Error('invalid JSON')); } });
    req.on('error', reject);
  });
}
function serveFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  fs.readFile(filePath, (err, data) => {
    if (err) { sendJson(res, 404, { error: 'not found' }); return; }
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'public, max-age=3600' });
    res.end(data);
  });
}

// ---- Email sending ----
// SendGrid (HTTPS API) is tried FIRST when SENDGRID_API_KEY is set, because
// it can send to any email address once the sender is verified as a
// SendGrid Single Sender (no domain purchase needed), and Render's free
// instances can reach it over HTTPS. Resend is second, SMTP (nodemailer)
// is the fallback when no API key is set. No path ever returns or logs
// the API key / password.
//
// sendEmail() is the shared sender for every email the app sends:
// sign-up verification codes (via sendVerificationEmail below) and
// admin alerts for new orders/requests (via notifyAdmin below).
async function sendEmail(email, subject, text, replyTo) {

  // 1. Brevo transactional email (HTTPS API; verified sender required).
  if (process.env.BREVO_API_KEY) {
    const from = process.env.EMAIL_FROM || 'robertschmitt585@gmail.com';
    const senderName = process.env.EMAIL_FROM_NAME || 'Tesla Motors';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const r = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        signal: ctrl.signal,
        headers: {
          'api-key': process.env.BREVO_API_KEY,
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
        body: JSON.stringify({
          sender: { name: senderName, email: from },
          to: [{ email }],
          subject,
          textContent: text,
          ...(replyTo ? { replyTo: { email: replyTo } } : {}),
        }),
      });
      if (!r.ok) {
        let detail = 'Brevo returned ' + r.status;
        try { const body = await r.json(); if (body && body.message) detail += ': ' + body.message; } catch (_) {}
        return { sent: false, status: 'failed', detail: 'Email sending failed: ' + detail };
      }
      return { sent: true, status: 'sent', detail: 'Emailed from ' + from + ' via Brevo.' };
    } catch (e) {
      return { sent: false, status: 'failed', detail: 'Email sending failed: ' + (e.name === 'AbortError' ? 'Brevo request timed out' : e.message) };
    } finally { clearTimeout(timer); }
  }

  // 2. SendGrid (preferred on Render — sends to any email address)
  if (process.env.SENDGRID_API_KEY) {
    const from = process.env.EMAIL_FROM || 'teslamotoroffical@gmail.com';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const r = await fetch('https://api.sendgrid.com/v3/mail/send', {
        method: 'POST',
        signal: ctrl.signal,
        headers: {
          'Authorization': 'Bearer ' + process.env.SENDGRID_API_KEY,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          personalizations: [{ to: [{ email }] }],
          from: { email: from },
          subject,
          content: [{ type: 'text/plain', value: text }],
          ...(replyTo ? { reply_to: { email: replyTo } } : {}),
        }),
      });
      if (!r.ok) return { sent: false, status: 'failed', detail: 'Email sending failed: SendGrid returned ' + r.status };
      return { sent: true, status: 'sent', detail: 'Emailed from ' + from + '.' };
    } catch (e) {
      return { sent: false, status: 'failed', detail: 'Email sending failed: ' + (e.name === 'AbortError' ? 'SendGrid request timed out' : e.message) };
    } finally { clearTimeout(timer); }
  }

  // 3. Resend (test mode only delivers to the account owner's email)
  if (process.env.RESEND_API_KEY) {
    const from = process.env.EMAIL_FROM || process.env.SMTP_USER || 'TESLA INTL <onboarding@resend.dev>';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        signal: ctrl.signal,
        headers: {
          'Authorization': 'Bearer ' + process.env.RESEND_API_KEY,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to: [email],
          ...(replyTo ? { reply_to: replyTo } : {}),
          subject,
          text,
          html: `<p>${text.replace(/</g, '&lt;').replace(/\n/g, '<br>')}</p>`,
        }),
      });
      if (!r.ok) return { sent: false, status: 'failed', detail: 'Email sending failed: Resend returned ' + r.status };
      return { sent: true, status: 'sent', detail: 'Emailed from ' + from + '.' };
    } catch (e) {
      return { sent: false, status: 'failed', detail: 'Email sending failed: ' + (e.name === 'AbortError' ? 'Resend request timed out' : e.message) };
    } finally { clearTimeout(timer); }
  }
  // 4. SMTP fallback (nodemailer), with a 10-second connection timeout so
  // a blocked SMTP connection fails fast instead of hanging the request.
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) {
    return { sent: false, status: 'not_configured', detail: 'No email sender is configured, so no email was sent. Set SENDGRID_API_KEY (preferred on Render) or RESEND_API_KEY, or SMTP_HOST, SMTP_USER and SMTP_PASS, or use ALLOW_DEV_CODE=true locally.' };
  }
  const from = process.env.EMAIL_FROM || process.env.SMTP_USER || 'teslamotoroffical@gmail.com';
  let nodemailer;
  try { nodemailer = require('nodemailer'); } catch (e) { return { sent: false, status: 'failed', detail: 'nodemailer is not installed; run npm install.' }; }
  try {
    const transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST, port: parseInt(process.env.SMTP_PORT || '587', 10), secure: process.env.SMTP_PORT === '465',
      connectionTimeout: 10000, socketTimeout: 10000, greetingTimeout: 10000,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    });
    await transporter.sendMail({ from, to: email, subject, text, ...(replyTo ? { replyTo } : {}) });
    return { sent: true, status: 'sent', detail: 'Emailed from ' + from + '.' };
  } catch (e) { return { sent: false, status: 'failed', detail: 'Email sending failed: ' + e.message }; }
}

// Sign-up verification code, sent through the shared sendEmail helper.
async function sendVerificationEmail(email, code) {
  return sendEmail(
    email,
    'Your TESLA INTL verification code',
    `Your TESLA INTL verification code is ${code}. It expires in 15 minutes. If you did not ask for this code, ignore this email.`
  );
}

// ---- Admin email alerts ----
// After a customer order or request is saved, an alert email goes to
// the configured support email address through the same sendEmail helper as the
// verification codes (SendGrid first, Resend second, SMTP last).
// Alerts are fire-and-forget: the send is started after the record is
// saved and the response to the customer is already being returned, so
// a slow or failed send can never break or delay the customer flow.
// A failure is only logged. Alerts never include password hashes,
// payment references, full bank numbers, wallet addresses, API keys
// or verification codes.
function notifyAdmin(type, reference, details) {
  const subject = 'TESLA INT\'L — New ' + type + ': ' + reference;
  const lines = [
    'A new ' + type + ' was placed on TESLA INT\'L.',
    '',
    'Type: ' + type,
    'Reference: ' + reference,
    ...details,
    'Date/time: ' + new Date().toISOString(),
    '',
    'See the full record in the Admin Panel (sign in with the configured admin account).',
  ];
  sendEmail(process.env.SUPPORT_EMAIL || CATALOG.SUPPORT_EMAIL, subject, lines.join('\n')).then((r) => {
    if (r && !r.sent) console.log('[tesla-app] Admin alert not sent (' + type + ' ' + reference + '): ' + r.detail);
    else console.log('[tesla-app] Admin alert sent (' + type + ' ' + reference + ').');
  }).catch((e) => console.log('[tesla-app] Admin alert failed (' + type + ' ' + reference + '): ' + e.message));
}

// ---- Market data: live fetch with honest fallback ----
const MARKET_SNAPSHOT = [
  { symbol: 'TSLA', name: 'Tesla, Inc. (TSLA)', price: 358.22, changePct: 4.23, kind: 'stock' },
  { symbol: 'BTC', name: 'Bitcoin (BTC)', price: 75722, changePct: -0.21, kind: 'token' },
  { symbol: 'ETH', name: 'Ethereum (ETH)', price: 2234.24, changePct: -0.24, kind: 'token' },
  { symbol: 'SOL', name: 'Solana (SOL)', price: 89.39, changePct: -0.91, kind: 'token' },
];
async function fetchJson(url, timeoutMs) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs || 5000);
  try { const r = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'Mozilla/5.0' } }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
  finally { clearTimeout(t); }
}
// ---- Yahoo Finance live stock signal (TSLA) ----
// Fetches TSLA from Yahoo Finance's chart API (query1, with query2 as
// fallback), 5 seconds per attempt, and derives a simple price-trend
// signal ONLY from the fetched data: the 5-day change of the closing
// price. "Uptrend" / "Downtrend" / "Flat" is a trend label, NOT
// investment advice — no buy/sell recommendation, no guaranteed
// returns. If Yahoo cannot be reached, the labelled snapshot fallback
// is returned and no live price is ever faked. Live results are
// cached server-side for 60 seconds.
const MARKET_CACHE_MS = 60 * 1000;
let marketCache = null; // { at, data }
function tslaSignal(changePct5d) {
  if (changePct5d === null || changePct5d === undefined || Number.isNaN(changePct5d)) return null;
  if (changePct5d > 0.5) return 'Uptrend';
  if (changePct5d < -0.5) return 'Downtrend';
  return 'Flat';
}
async function fetchTslaChart() {
  const url = 'https://query1.finance.yahoo.com/v8/finance/chart/TSLA?interval=1d&range=5d';
  const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
  let lastErr = null;
  for (const host of hosts) {
    try { return await fetchJson(url.replace('query1.finance.yahoo.com', host), 5000); }
    catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('Yahoo Finance unreachable');
}
async function getMarket() {
  if (marketCache && Date.now() - marketCache.at < MARKET_CACHE_MS) return marketCache.data;
  let tsla = null, coins = null;
  try { tsla = await fetchTslaChart(); } catch (e) { tsla = null; }
  try { coins = await fetchJson('https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum,solana&vs_currencies=usd&include_24hr_change=true', 5000); } catch (e) { coins = null; }
  const meta = tsla && tsla.chart && tsla.chart.result && tsla.chart.result[0] && tsla.chart.result[0].meta;
  const closes = tsla && tsla.chart && tsla.chart.result && tsla.chart.result[0]
    && tsla.chart.result[0].indicators && tsla.chart.result[0].indicators.quote
    && tsla.chart.result[0].indicators.quote[0] && tsla.chart.result[0].indicators.quote[0].close;
  let changePct5d = null, trendStart = null, trendEnd = null;
  if (Array.isArray(closes)) {
    const valid = closes.filter((c) => typeof c === 'number' && !Number.isNaN(c));
    if (valid.length >= 2) {
      trendStart = valid[0]; trendEnd = valid[valid.length - 1];
      changePct5d = ((trendEnd - trendStart) / trendStart) * 100;
    }
  }
  if (!meta || !meta.regularMarketPrice) {
    const data = { live: false, asOf: new Date().toISOString(), note: 'Live prices could not be fetched right now; showing the last known snapshot. Prices below are not live.', items: MARKET_SNAPSHOT };
    marketCache = { at: Date.now(), data };
    return data;
  }
  const items = [
    {
      symbol: 'TSLA', name: 'Tesla, Inc. (TSLA)', kind: 'stock',
      price: meta.regularMarketPrice,
      change: typeof meta.regularMarketChange === 'number' ? meta.regularMarketChange : null,
      changePct: meta.regularMarketChangePercent,
      previousClose: typeof meta.previousClose === 'number' ? meta.previousClose : null,
      dayHigh: typeof meta.regularMarketDayHigh === 'number' ? meta.regularMarketDayHigh : null,
      dayLow: typeof meta.regularMarketDayLow === 'number' ? meta.regularMarketDayLow : null,
      marketState: meta.marketState || null,
      changePct5d,
      trend: changePct5d === null ? null : { from: trendStart, to: trendEnd, changePct: changePct5d },
      signal: tslaSignal(changePct5d),
      signalNote: 'Price-trend signal from the last 5 trading days only — not investment advice, no buy/sell recommendation, returns never guaranteed.',
    },
  ];
  if (coins && coins.bitcoin && coins.ethereum && coins.solana) {
    items.push(
      { symbol: 'BTC', name: 'Bitcoin (BTC)', price: coins.bitcoin.usd, changePct: coins.bitcoin.usd_24h_change, kind: 'token' },
      { symbol: 'ETH', name: 'Ethereum (ETH)', price: coins.ethereum.usd, changePct: coins.ethereum.usd_24h_change, kind: 'token' },
      { symbol: 'SOL', name: 'Solana (SOL)', price: coins.solana.usd, changePct: coins.solana.usd_24h_change, kind: 'token' },
    );
  } else {
    items.push(...MARKET_SNAPSHOT.filter((s) => s.symbol !== 'TSLA'));
  }
  const data = { live: true, asOf: new Date((meta.regularMarketTime || Math.floor(Date.now() / 1000)) * 1000).toISOString(), items };
  marketCache = { at: Date.now(), data };
  return data;
}

// ---- Kraken & Robinhood APIs (connection support only) ----
// NO live trading, NO automatic trades, NO money movement anywhere
// in this app. Stock/token requests stay request-only, exactly as
// before — Robert places any trade himself, manually.
//
// Keys come ONLY from Render env vars, set by Robert in the
// dashboard: KRAKEN_API_KEY / KRAKEN_API_SECRET, ROBINHOOD_API_KEY /
// ROBINHOOD_API_SECRET. No real key or secret is ever in this repo,
// and none is ever logged or returned by any endpoint. With no keys
// set, the feature reports "not connected" — a connection or a
// balance is never faked.
//
// Kraken: public prices need no auth (public Ticker endpoint).
// Private calls use the documented HMAC-SHA512 signing from
// docs.kraken.com: signature = base64(HMAC-SHA512(base64decode
// (secret), path + SHA256(nonce + POST data))).
//
// Robinhood: public crypto prices come from Robinhood's public
// market-data API (api.robinhood.com, no auth needed). The account
// balance uses Robinhood's official Crypto Trading API
// (trading.robinhood.com) with the documented Ed25519 signature
// (X-API-KEY / X-SIGNATURE / X-TIMESTAMP headers). If the key is
// missing or the endpoint cannot be used, the balance is reported
// as "not available" — never faked.
const BROKER_CACHE_MS = 60 * 1000;
let brokerCache = null; // { at, data }
function brokerStatus() {
  const krakenKey = !!(process.env.KRAKEN_API_KEY && process.env.KRAKEN_API_SECRET);
  const robinhoodKey = !!(process.env.ROBINHOOD_API_KEY && process.env.ROBINHOOD_API_SECRET);
  return {
    kraken: {
      name: 'Kraken', connected: krakenKey, keyPresent: krakenKey,
      capabilities: [
        'Live crypto prices (public — no key needed)',
        'Account balance check (admin only — needs Kraken API key + secret)',
      ],
      note: krakenKey
        ? 'Connected — Kraken API key is set in Render.'
        : 'Not connected — add KRAKEN_API_KEY and KRAKEN_API_SECRET in Render (Environment) to connect.',
    },
    robinhood: {
      name: 'Robinhood', connected: robinhoodKey, keyPresent: robinhoodKey,
      capabilities: [
        'Live crypto prices (public — no key needed)',
        'Account balance check (admin only — needs Robinhood Crypto API key + secret)',
      ],
      note: robinhoodKey
        ? 'Connected — Robinhood API key is set in Render.'
        : 'Not connected — add ROBINHOOD_API_KEY and ROBINHOOD_API_SECRET in Render (Environment) to connect.',
    },
    trading: 'No live trading happens on this site — stock/token requests are saved for Robert to place manually.',
  };
}
async function fetchKrakenTicker() {
  // Public Ticker: https://api.kraken.com/0/public/Ticker?pair=XBTUSD,ETHUSD,SOLUSD
  // result keys are XXBTZUSD / XETHZUSD / SOLUSD; c[0] = last trade
  // price, o = today's open price (for the 24h change).
  const j = await fetchJson('https://api.kraken.com/0/public/Ticker?pair=XBTUSD,ETHUSD,SOLUSD', 5000);
  if (!j || !j.result) throw new Error('Kraken returned no prices');
  const out = {};
  const map = { XXBTZUSD: 'BTC', XETHZUSD: 'ETH', SOLUSD: 'SOL' };
  for (const [key, symbol] of Object.entries(map)) {
    const t = j.result[key];
    if (!t || !t.c || !t.c[0]) continue;
    const price = Number(t.c[0]);
    const open = t.o ? Number(t.o) : null;
    out[symbol] = { price, changePct: (open && open > 0) ? ((price - open) / open) * 100 : null };
  }
  return out;
}
async function fetchRobinhoodQuotes() {
  // Robinhood public market-data API (no auth needed):
  // https://api.robinhood.com/marketdata/forex/quotes/?symbols=BTCUSD,ETHUSD,SOLUSD
  // Each result has mark_price (current price) and open_price.
  const j = await fetchJson('https://api.robinhood.com/marketdata/forex/quotes/?symbols=BTCUSD,ETHUSD,SOLUSD', 5000);
  const out = {};
  for (const r of (j && j.results) || []) {
    const symbol = String(r.symbol || '').replace('USD', '');
    if (!['BTC', 'ETH', 'SOL'].includes(symbol) || !r.mark_price) continue;
    const price = Number(r.mark_price);
    const open = r.open_price ? Number(r.open_price) : null;
    out[symbol] = { price, changePct: (open && open > 0) ? ((price - open) / open) * 100 : null };
  }
  return out;
}
async function getBrokerPrices() {
  if (brokerCache && Date.now() - brokerCache.at < BROKER_CACHE_MS) return brokerCache.data;
  let kraken = null, robinhood = null;
  try { kraken = await fetchKrakenTicker(); } catch (e) { kraken = null; }
  try { robinhood = await fetchRobinhoodQuotes(); } catch (e) { robinhood = null; }
  // TSLA is not listed on either crypto exchange — reuse the Yahoo
  // Finance market data (live when reachable, labelled snapshot if not).
  const market = await getMarket();
  const tsla = (market.items || []).find((i) => i.symbol === 'TSLA') || MARKET_SNAPSHOT[0];
  const names = { BTC: 'Bitcoin (BTC)', ETH: 'Ethereum (ETH)', SOL: 'Solana (SOL)' };
  const items = ['BTC', 'ETH', 'SOL'].map((symbol) => ({
    symbol, name: names[symbol], kind: 'token',
    kraken: kraken && kraken[symbol] ? kraken[symbol] : null,
    robinhood: robinhood && robinhood[symbol] ? robinhood[symbol] : null,
  }));
  items.unshift({
    symbol: 'TSLA', name: 'Tesla, Inc. (TSLA)', kind: 'stock',
    price: tsla.price, changePct: tsla.changePct,
    source: market.live ? 'yahoo' : 'snapshot',
    note: market.live ? null : 'TSLA is not listed on Kraken or Robinhood; showing the last known snapshot, labelled as not live.',
  });
  const anyLive = !!(kraken || robinhood);
  const data = {
    live: anyLive || market.live,
    asOf: market.asOf || new Date().toISOString(),
    sources: { kraken: !!kraken, robinhood: !!robinhood, tsla: market.live ? 'yahoo-live' : 'snapshot' },
    note: anyLive
      ? 'Live crypto prices from Kraken and Robinhood public APIs.'
      : 'Live prices could not be fetched right now; showing the last known snapshot. Prices below are not live.',
    items,
  };
  brokerCache = { at: Date.now(), data };
  return data;
}
async function krakenPrivate(method, params) {
  const key = process.env.KRAKEN_API_KEY;
  const secret = process.env.KRAKEN_API_SECRET;
  if (!key || !secret) throw new Error('not_connected');
  const apiPath = '/0/private/' + method;
  const nonce = String(Date.now() * 1000);
  const postData = 'nonce=' + nonce + (params ? '&' + new URLSearchParams(params).toString() : '');
  const hash = crypto.createHash('sha256').update(nonce + postData).digest();
  const hmac = crypto.createHmac('sha512', Buffer.from(secret, 'base64'));
  hmac.update(Buffer.concat([Buffer.from(apiPath, 'utf8'), hash]));
  const signature = hmac.digest('base64');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const r = await fetch('https://api.kraken.com' + apiPath, {
      method: 'POST', signal: ctrl.signal,
      headers: { 'API-Key': key, 'API-Sign': signature, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: postData,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('Kraken returned HTTP ' + r.status);
    if (j.error && j.error.length) throw new Error('Kraken: ' + j.error.join('; '));
    return j.result || {};
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('Kraken request timed out');
    throw e;
  } finally { clearTimeout(timer); }
}
async function robinhoodHoldings() {
  const key = process.env.ROBINHOOD_API_KEY;
  const secret = process.env.ROBINHOOD_API_SECRET;
  if (!key || !secret) throw new Error('not_connected');
  // Robinhood Crypto Trading API (official): Ed25519 signature over
  // apiKey + timestamp + path + method + body. The secret is the
  // base64-encoded 32-byte Ed25519 seed; wrap it as a PKCS#8 DER key.
  const seed = Buffer.from(secret, 'base64');
  if (seed.length !== 32) throw new Error('bad_key');
  const pkcs8Prefix = Buffer.from('302e020100300506032b657004220420', 'hex');
  const privateKey = crypto.createPrivateKey({ key: Buffer.concat([pkcs8Prefix, seed]), format: 'der', type: 'pkcs8' });
  const apiPath = '/api/v1/crypto/trading/holdings/';
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const message = key + timestamp + apiPath + 'GET' + '';
  const signature = crypto.sign(null, Buffer.from(message, 'utf8'), privateKey).toString('base64');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const r = await fetch('https://trading.robinhood.com' + apiPath, {
      method: 'GET', signal: ctrl.signal,
      headers: { 'X-API-KEY': key, 'X-SIGNATURE': signature, 'X-TIMESTAMP': timestamp },
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('Robinhood returned HTTP ' + r.status);
    const results = Array.isArray(j.results) ? j.results : [];
    return results.map((h) => ({
      asset: h.asset_code || h.asset || '',
      quantity: h.total_quantity || h.quantity || null,
      available: h.quantity_available_for_trading || null,
    })).filter((h) => h.asset);
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('Robinhood request timed out');
    throw e;
  } finally { clearTimeout(timer); }
}

// Short in-memory anti-spam window for public enquiries (per server instance).
const supportEnquiryAttempts = new Map();

// ---- API ----
async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // api/...
  const method = req.method;

  // Public reads
  if (method === 'GET' && url.pathname === '/api/health') return sendJson(res, 200, { ok: true, service: 'tesla-motors', storage: usePg ? 'postgres' : 'json', time: new Date().toISOString() });
  if (method === 'GET' && url.pathname === '/api/models') return sendJson(res, 200, { models: MODELS, supportEmail: CATALOG.SUPPORT_EMAIL, hq: CATALOG.HQ_ADDRESS });
  if (method === 'GET' && url.pathname === '/api/market') return sendJson(res, 200, await getMarket());
  if (method === 'GET' && url.pathname === '/api/brokers/status') return sendJson(res, 200, { brokers: brokerStatus() });
  if (method === 'GET' && url.pathname === '/api/brokers/prices') return sendJson(res, 200, await getBrokerPrices());
  if (method === 'GET' && url.pathname === '/api/investment-plans') return sendJson(res, 200, { plans: PLANS });

  // Public sales/support enquiry. Uses the configured server email sender.
  if (method === 'POST' && url.pathname === '/api/support-enquiries') {
    const now = Date.now();
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
    const recent = (supportEnquiryAttempts.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
    if (recent.length >= 3) return sendJson(res, 429, { error: 'Too many enquiries. Please try again in a few minutes.' });
    const body = await readBody(req, 12 * 1024);
    if (String(body.website || '').trim()) return sendJson(res, 200, { ok: true, message: 'Your enquiry has been received.' });
    const name = String(body.name || '').trim().slice(0, 100);
    const email = String(body.email || '').trim().toLowerCase();
    const interest = String(body.interest || '').trim().slice(0, 120);
    const message = String(body.message || '').trim().slice(0, 3000);
    if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !interest || !message) return sendJson(res, 400, { error: 'Please provide your name, a valid email, an enquiry type and a message.' });
    recent.push(now); supportEnquiryAttempts.set(ip, recent);
    const subject = 'Website sales enquiry — ' + interest;
    const content = ['A new customer enquiry was submitted on TESLA INTL.', '', 'Name: ' + name, 'Reply email: ' + email, 'Interested in: ' + interest, '', 'Message:', message, '', 'Received: ' + new Date(now).toISOString()].join('\n');
    const result = await sendEmail(process.env.SUPPORT_EMAIL || 'teslamotoroffical@gmail.com', subject, content, email);
    if (!result || !result.sent) {
      console.error('[tesla-app] Support enquiry email was not sent:', result && result.detail ? result.detail : 'unknown email error');
      return sendJson(res, 503, { error: 'Your enquiry could not be emailed right now. Please try again later or contact teslamotoroffical@gmail.com directly.' });
    }
    return sendJson(res, 200, { ok: true, message: 'Thanks — your enquiry has been sent to our support team.' });
  }

  // Email verification
  if (method === 'POST' && url.pathname === '/api/auth/request-code') {
    const body = await readBody(req);
    const email = String(body.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return sendJson(res, 400, { error: 'Enter a valid email address.' });
    const now = Date.now();
    const existing = db.verifications.find((v) => v.email === email);
    if (existing && now - new Date(existing.lastSentAt).getTime() < RESEND_COOLDOWN_MS) {
      const wait = Math.ceil((RESEND_COOLDOWN_MS - (now - new Date(existing.lastSentAt).getTime())) / 1000);
      return sendJson(res, 429, { error: 'Please wait ' + wait + ' seconds before requesting another code.', cooldownSeconds: wait });
    }
    const code = String(Math.floor(100000 + Math.random() * 900000));
    const rec = { email, codeHash: hashCode(code), expiresAt: new Date(now + CODE_TTL_MS).toISOString(), attempts: 0, lastSentAt: new Date(now).toISOString(), sendStatus: 'pending', sendDetail: '', devCode: ALLOW_DEV_CODE ? code : undefined };
    db.verifications = db.verifications.filter((v) => v.email !== email); db.verifications.push(rec);
    const result = await sendVerificationEmail(email, code);
    rec.sendStatus = result.status; rec.sendDetail = result.detail; await saveDb();
    if (!result.sent) return sendJson(res, 200, { ok: true, email, sendStatus: result.status, message: 'A code was generated, but it was NOT emailed: ' + result.detail });
    return sendJson(res, 200, { ok: true, email, sendStatus: 'sent', message: 'A 6-digit code was emailed to ' + email + ' from ' + (process.env.EMAIL_FROM || process.env.SMTP_USER || 'teslamotoroffical@gmail.com') + '. It expires in 15 minutes.' });
  }
  if (method === 'GET' && url.pathname === '/api/auth/dev-code') {
    if (!ALLOW_DEV_CODE) return sendJson(res, 403, { error: 'Dev code route is disabled. Set ALLOW_DEV_CODE=true locally only.' });
    const email = String(url.searchParams.get('email') || '').trim().toLowerCase();
    const rec = db.verifications.find((v) => v.email === email);
    if (!rec || new Date(rec.expiresAt).getTime() < Date.now()) return sendJson(res, 404, { error: 'No live code for that email. Request a code first.' });
    return sendJson(res, 200, { email, note: 'DEV ONLY - this route is disabled unless ALLOW_DEV_CODE=true. Never enable it in production.', code: rec.devCode || null });
  }
  if (method === 'POST' && url.pathname === '/api/auth/verify-code') {
    const body = await readBody(req);
    const email = String(body.email || '').trim().toLowerCase();
    const code = String(body.code || '').trim();
    const rec = db.verifications.find((v) => v.email === email);
    if (!rec) return sendJson(res, 400, { error: 'No code was requested for this email.' });
    if (new Date(rec.expiresAt).getTime() < Date.now()) return sendJson(res, 400, { error: 'That code has expired. Request a new one.' });
    if (rec.attempts >= 5) return sendJson(res, 400, { error: 'Too many attempts. Request a new code.' });
    rec.attempts += 1;
    if (rec.codeHash !== hashCode(code)) { await saveDb(); return sendJson(res, 400, { error: 'That code is not correct. Check the email and try again.' }); }
    if (!db.verifiedEmails.includes(email)) db.verifiedEmails.push(email);
    await saveDb();
    return sendJson(res, 200, { ok: true, email, verified: true });
  }

  // Sign up / sign in
  if (method === 'POST' && url.pathname === '/api/auth/signup') {
    const body = await readBody(req);
    const name = String(body.name || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const phone = String(body.phone || '').trim();
    const password = String(body.password || '');
    if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 6) return sendJson(res, 400, { error: 'Enter your name, a valid email and a password of at least 6 characters.' });
    if (!db.verifiedEmails.includes(email)) return sendJson(res, 400, { error: 'Verify your email first: request a code, enter it, then create your account.' });
    if (db.users.find((u) => u.email === email)) return sendJson(res, 400, { error: 'An account already exists for that email. Sign in instead.' });
    const salt = crypto.randomBytes(16).toString('hex');
    const user = { id: uid('user'), name, email, phone, passwordHash: hashPassword(password, salt), salt, emailVerified: true, createdAt: new Date().toISOString() };
    db.users.push(user);
    const token = crypto.randomBytes(24).toString('hex');
    db.sessions.push({ token, userId: user.id, expiresAt: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString() });
    await saveDb();
    // Notify the configured inbox after the new account is safely saved.
    // Never include passwords, password hashes, salts or session tokens.
    sendEmail(
      SIGNUP_ALERT_EMAIL,
      "TESLA INT'L — New customer registration",
      [
        "A new customer has registered on TESLA INT'L.",
        '',
        'Name: ' + user.name,
        'Email: ' + user.email,
        'Phone: ' + (user.phone || 'Not provided'),
        'Email verified: ' + (user.emailVerified ? 'Yes' : 'No'),
        'Registration date/time: ' + user.createdAt,
        'Customer ID: ' + user.id,
      ].join('\n')
    ).then((result) => {
      if (result && !result.sent) console.log('[tesla-app] Signup alert not sent: ' + result.detail);
      else console.log('[tesla-app] Signup alert sent for ' + user.id + '.');
    }).catch((error) => console.log('[tesla-app] Signup alert failed: ' + error.message));
    return sendJson(res, 201, { ok: true, token, user: publicUser(user) });
  }
  if (method === 'POST' && url.pathname === '/api/auth/signin') {
    const body = await readBody(req);
    const email = String(body.email || '').trim().toLowerCase();
    const user = db.users.find((u) => u.email === email);
    if (!user || hashPassword(String(body.password || ''), user.salt) !== user.passwordHash) return sendJson(res, 401, { error: 'Email or password is not correct.' });
    const token = crypto.randomBytes(24).toString('hex');
    db.sessions.push({ token, userId: user.id, expiresAt: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString() });
    await saveDb();
    return sendJson(res, 200, { ok: true, token, user: publicUser(user) });
  }

  // Everything below needs a signed-in user
  const user = authUser(req);
  if (!user) return sendJson(res, 401, { error: 'Sign in first.' });

  // ---- Admin Panel (Robert only) ----
  // Guarded server-side by email, not by anything the browser claims.
  // Nothing returned here ever includes a password hash, a payment
  // reference (card last-4 / gift-card code), a key, or a full bank
  // number — orders show the payment method only.
  function adminOrder(o) {
    return {
      id: o.id, modelId: o.modelId, modelName: o.modelName, trim: o.trim,
      price: o.price, originalPrice: o.originalPrice, preorder: !!o.preorder,
      paymentMethod: o.paymentMethod || '', billingName: o.billingName || '',
      deliveryAddress: o.deliveryAddress || '', phone: o.phone || '',
      downPaymentStrategy: o.downPaymentStrategy, downPayment: o.downPayment,
      downPaymentDueNow: o.downPaymentDueNow, downPaymentRemaining: o.downPaymentRemaining,
      balanceAfterDownPayment: o.balanceAfterDownPayment, instalments: o.instalments || null,
      status: o.status, receipt: o.receipt ? { filename: o.receipt.filename, mimeType: o.receipt.mimeType, sizeBytes: o.receipt.sizeBytes, uploadedAt: o.receipt.uploadedAt } : null,
      userId: o.userId, createdAt: o.createdAt,
    };
  }
  function adminSub(s) {
    return {
      id: s.id, period: s.period, price: s.price, paymentMethod: s.paymentMethod || '',
      status: s.status, receipt: s.receipt ? { filename: s.receipt.filename, mimeType: s.receipt.mimeType, sizeBytes: s.receipt.sizeBytes, uploadedAt: s.receipt.uploadedAt } : null,
      userId: s.userId, createdAt: s.createdAt,
    };
  }
  function requireAdmin() {
    if (user.email !== ADMIN_EMAIL) { sendJson(res, 403, { error: 'Admin only.' }); return false; }
    return true;
  }
  // Wallet payment submissions are reviewed and approved manually by the admin.
  if (method === 'GET' && url.pathname === '/api/admin/wallet-payments') {
    if (!requireAdmin()) return;
    const payments = db.orders.filter((o) => String(o.modelId || '').startsWith('wallet-payment:'))
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .map((o) => {
        const customer = db.users.find((u) => u.id === o.userId);
        return { id: o.id, asset: String(o.modelId).split(':')[1], purpose: o.trim,
          amount: Number(o.price), txHash: o.paymentReference || '', status: o.status,
          customerName: customer ? customer.name : '', customerEmail: customer ? customer.email : '',
          createdAt: o.createdAt, reviewedAt: o.reviewedAt || null, adminNote: o.adminNote || '' };
      });
    return sendJson(res, 200, { payments });
  }
  if (method === 'PATCH' && /^\\/api\\/admin\\/wallet-payments\\/[^/]+$/.test(url.pathname)) {
    if (!requireAdmin()) return;
    const body = await readBody(req);
    const status = String(body.status || '');
    if (!['Approved', 'Rejected', 'Under review'].includes(status)) return sendJson(res, 400, { error: 'Choose Approved, Rejected or Under review.' });
    const item = db.orders.find((o) => o.id === parts[3] && String(o.modelId || '').startsWith('wallet-payment:'));
    if (!item) return sendJson(res, 404, { error: 'Wallet payment submission not found.' });
    item.status = status;
    item.reviewedAt = new Date().toISOString();
    item.adminNote = String(body.adminNote || '').trim().slice(0, 500);
    await saveDb();
    return sendJson(res, 200, { ok: true, payment: { id: item.id, status: item.status, reviewedAt: item.reviewedAt } });
  }
  if (method === 'GET' && url.pathname === '/api/admin/overview') {
    if (!requireAdmin()) return;
    const sortedOrders = [...db.orders].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    const byUser = (id) => db.users.find((u) => u.id === id);
    return sendJson(res, 200, {
      storage: usePg ? 'postgres' : 'json',      totals: {
        users: db.users.length,
        orders: db.orders.length,
        orderValue: db.orders.reduce((n, o) => n + (Number(o.price) || 0), 0),
        stockRequests: db.stockRequests.length,
        investments: db.investments.length,
        investmentAmount: db.investments.reduce((n, v) => n + (Number(v.amount) || 0), 0),
        subscriptions: db.subscriptions.length,
        donations: db.donations.length,
        donationAmount: db.donations.reduce((n, d) => n + (Number(d.amount) || 0), 0),
        familySupportRequests: (db.familySupportRequests || []).length,
      },
      recentOrders: sortedOrders.slice(0, 20).map((o) => Object.assign(adminOrder(o), { userName: byUser(o.userId) ? byUser(o.userId).name : '', userEmail: byUser(o.userId) ? byUser(o.userId).email : '' })),
    });
  }
  if (method === 'GET' && url.pathname === '/api/admin/customers') {
    if (!requireAdmin()) return;
    return sendJson(res, 200, {
      customers: [...db.users].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).map((u) => Object.assign(publicUser(u), {
        counts: {
          orders: db.orders.filter((o) => o.userId === u.id).length,
          stockRequests: db.stockRequests.filter((s) => s.userId === u.id).length,
          investments: db.investments.filter((v) => v.userId === u.id).length,
          subscriptions: db.subscriptions.filter((s) => s.userId === u.id).length,
          donations: db.donations.filter((d) => d.userId === u.id).length,
          familySupportRequests: (db.familySupportRequests || []).filter((f) => f.userId === u.id).length,
        },
      })),
    });
  }
  if (method === 'GET' && /^\/api\/admin\/customers\/[^/]+$/.test(url.pathname)) {
    if (!requireAdmin()) return;
    const target = db.users.find((u) => u.id === parts[3]);
    if (!target) return sendJson(res, 404, { error: 'Customer not found.' });
    const addresses = [];
    for (const o of db.orders.filter((x) => x.userId === target.id)) {
      const a = { billingName: o.billingName || '', deliveryAddress: o.deliveryAddress || '', phone: o.phone || '' };
      if ((a.billingName || a.deliveryAddress) && !addresses.some((x) => x.deliveryAddress === a.deliveryAddress && x.billingName === a.billingName)) addresses.push(a);
    }
    return sendJson(res, 200, {
      user: publicUser(target),
      addresses,
      orders: db.orders.filter((o) => o.userId === target.id).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).map(adminOrder),
      stockRequests: db.stockRequests.filter((s) => s.userId === target.id).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)),
      investments: db.investments.filter((v) => v.userId === target.id).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)),
      subscriptions: db.subscriptions.filter((s) => s.userId === target.id).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).map(adminSub),
      donations: db.donations.filter((d) => d.userId === target.id).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)),
      savedCars: db.savedCars.filter((c) => c.userId === target.id).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)),
      familySupportRequests: (db.familySupportRequests || []).filter((f) => f.userId === target.id).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)),
      settings: db.settings[target.id] || null,
    });
  }
  // Admin: list all Family Support requests (with the customer attached),
  // and change a request's status. Admin only, same as the rest of the panel.
  function publicFamilySupport(f) {
    const u = db.users.find((x) => x.id === f.userId);
    return {
      id: f.id, parentName: f.parentName || '', email: f.email || '', phone: f.phone || '',
      childrenCount: f.childrenCount, childrenAges: f.childrenAges || '', city: f.city || '',
      state: f.state || '', idType: f.idType || '', notes: f.notes || '', status: f.status || 'Received',
      approvedAmount: f.approvedAmount == null ? null : Number(f.approvedAmount),
      userId: f.userId, userName: u ? u.name : '', userEmail: u ? u.email : '', createdAt: f.createdAt,
    };
  }
  // What a family sees of their own request: the approved amount is
  // included ONLY once the request is Approved. Under review it shows
  // no amount — nothing is promised or shown before approval.
  function userFamilySupport(f) {
    return {
      id: f.id, parentName: f.parentName || '', email: f.email || '', phone: f.phone || '',
      childrenCount: f.childrenCount, childrenAges: f.childrenAges || '', city: f.city || '',
      state: f.state || '', idType: f.idType || '', notes: f.notes || '', status: f.status || 'Received',
      approvedAmount: f.status === 'Approved' && f.approvedAmount != null ? Number(f.approvedAmount) : null,
      userId: f.userId, createdAt: f.createdAt,
    };
  }
  if (method === 'GET' && url.pathname === '/api/admin/family-support') {
    if (!requireAdmin()) return;
    return sendJson(res, 200, { requests: [...(db.familySupportRequests || [])].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).map(publicFamilySupport) });
  }
  if (method === 'PATCH' && /^\/api\/admin\/family-support\/[^/]+$/.test(url.pathname)) {
    if (!requireAdmin()) return;
    const body = await readBody(req);
    const status = String(body.status || '');
    if (!['Received', 'Reviewing', 'Approved', 'Declined'].includes(status)) return sendJson(res, 400, { error: 'Status must be Received, Reviewing, Approved or Declined.' });
    const item = (db.familySupportRequests || []).find((f) => f.id === parts[3]);
    if (!item) return sendJson(res, 404, { error: 'Family Support request not found.' });
    // The approved amount is decided by the admin at review time, per
    // case, and only when approving. There is no default amount. An
    // amount set on a request that is not Approved is cleared, so no
    // amount is ever shown before approval.
    let amount = item.approvedAmount == null ? null : Number(item.approvedAmount);
    if (status !== 'Approved') { amount = null; }
    else if (body.approvedAmount !== undefined && body.approvedAmount !== null && body.approvedAmount !== '') {
      const n = Number(body.approvedAmount);
      if (!Number.isFinite(n) || n < 0) return sendJson(res, 400, { error: 'Approved amount must be 0 or more.' });
      amount = n;
    }
    item.status = status; item.approvedAmount = amount; await saveDb();
    return sendJson(res, 200, { ok: true, request: publicFamilySupport(item) });
  }

  // Broker balances — admin only. Connection support only: it
  // READS an account balance, it never trades and never moves money.
  // Kraken uses its signed private Balance endpoint; Robinhood uses
  // its official Crypto Trading API holdings endpoint. With no keys
  // set, the call is refused with a plain "connect your key first"
  // message — a balance is never faked. Keys are never logged or
  // returned; only asset codes and amounts come back.
  if (method === 'GET' && url.pathname === '/api/brokers/balances') {
    if (!requireAdmin()) return;
    const status = brokerStatus();
    if (!status.kraken.connected && !status.robinhood.connected) {
      return sendJson(res, 400, { error: 'Connect your Kraken/Robinhood API key in Render first.' });
    }
    const out = { kraken: null, robinhood: null };
    if (status.kraken.connected) {
      try {
        const result = await krakenPrivate('Balance', null);
        const balances = Object.entries(result || {}).map(([asset, amount]) => ({ asset, amount: String(amount) }));
        out.kraken = { available: true, balances };
      } catch (e) {
        out.kraken = { available: false, reason: 'api_error', message: 'Kraken balance is not available: ' + (e.message === 'not_connected' ? 'API key is not set.' : e.message) };
      }
    } else {
      out.kraken = { available: false, reason: 'not_connected', message: 'Connect your Kraken API key in Render first.' };
    }
    if (status.robinhood.connected) {
      try {
        const holdings = await robinhoodHoldings();
        out.robinhood = { available: true, holdings };
      } catch (e) {
        out.robinhood = { available: false, reason: 'api_error', message: 'Robinhood balance is not available: ' + (e.message === 'not_connected' ? 'API key is not set.' : e.message) };
      }
    } else {
      out.robinhood = { available: false, reason: 'not_connected', message: 'Connect your Robinhood API key in Render first.' };
    }
    return sendJson(res, 200, { brokers: out, note: 'Balance check only — no trading, no money movement.' });
  }

  const own = (arr) => arr.filter((x) => x.userId === user.id).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

  if (method === 'GET' && url.pathname === '/api/me') return sendJson(res, 200, { user: publicUser(user) });
  if (method === 'GET' && url.pathname === '/api/dashboard') {
    return sendJson(res, 200, {
      user: publicUser(user),
      orders: own(db.orders), stockRequests: own(db.stockRequests), investments: own(db.investments),
      subscriptions: own(db.subscriptions), donations: own(db.donations), savedCars: own(db.savedCars),
      energyRequests: own(db.energyRequests || []),
      familySupportRequests: own(db.familySupportRequests || []).map(userFamilySupport),
      settings: db.settings[user.id] || null,
    });
  }
  if (method === 'POST' && url.pathname === '/api/wallet-payments') {
    const body = await readBody(req);
    const asset = String(body.asset || '').toUpperCase();
    const purpose = String(body.purpose || '').trim();
    const amount = Number(body.amount);
    const txHash = String(body.txHash || '').trim();
    const validAssets = ['BTC', 'ETH', 'SOL'];
    const validPurposes = ['Deposit', 'Transfer', 'Investment funding', 'Order payment', 'Other'];
    if (!validAssets.includes(asset)) return sendJson(res, 400, { error: 'Choose BTC, ETH or SOL.' });
    if (!validPurposes.includes(purpose)) return sendJson(res, 400, { error: 'Choose a valid payment purpose.' });
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000000) return sendJson(res, 400, { error: 'Enter a valid amount greater than zero.' });
    if (txHash.length < 16 || txHash.length > 180 || !/^[a-zA-Z0-9]+$/.test(txHash)) return sendJson(res, 400, { error: 'Enter the transaction hash / transfer reference.' });
    const duplicate = db.orders.some((o) => String(o.modelId || '').startsWith('wallet-payment:') && o.paymentReference === txHash);
    if (duplicate) return sendJson(res, 409, { error: 'This transaction hash has already been submitted.' });
    const item = {
      id: uid('PAY'), modelId: 'wallet-payment:' + asset, modelName: 'Wallet payment (' + asset + ')',
      trim: purpose, price: amount, originalPrice: null, preorder: false,
      paymentMethod: asset.toLowerCase(), paymentReference: txHash, billingName: user.name || '',
      deliveryAddress: '', phone: user.phone || '', downPaymentStrategy: 'manual-review',
      downPayment: amount, downPaymentDueNow: amount, downPaymentRemaining: 0,
      balanceAfterDownPayment: 0, instalments: null, status: 'Pending manual review', receipt: null,
      userId: user.id, createdAt: new Date().toISOString(),
    };
    db.orders.push(item); await saveDb();
    notifyAdmin('Wallet payment for manual review', item.id, [
      'Customer: ' + (user.name || '') + ' (' + user.email + ')',
      'Asset: ' + asset, 'Purpose: ' + purpose, 'Amount: ' + amount + ' ' + asset,
      'Transaction hash: ' + txHash,
      'Status: Pending manual review — do not credit until independently checked.',
    ]);
    return sendJson(res, 201, { ok: true, reference: item.id, status: item.status,
      message: 'Payment proof submitted. Your account will only be updated after an administrator verifies and approves it.' });
  }
  if (method === 'GET' && url.pathname === '/api/wallet-payments') {
    const payments = own(db.orders).filter((o) => String(o.modelId || '').startsWith('wallet-payment:')).map((o) => ({
      id: o.id, asset: String(o.modelId).split(':')[1], purpose: o.trim,
      amount: Number(o.price), status: o.status, createdAt: o.createdAt,
      reviewedAt: o.reviewedAt || null, adminNote: o.adminNote || '',
    }));
    return sendJson(res, 200, { payments });
  }
  // Tesla Energy quote / request — request only, no payment, no live ordering.
  if (method === 'POST' && url.pathname === '/api/energy-requests') {
    const body = await readBody(req);
    const product = String(body.product || '').trim();
    const allowed = ['Solar Panels', 'Solar Roof', 'Powerwall', 'Powerwall + Solar'];
    if (!allowed.includes(product)) return sendJson(res, 400, { error: 'Choose Solar Panels, Solar Roof, Powerwall, or Powerwall + Solar.' });
    const item = {
      id: uid('ENR'), product,
      name: String(body.name || user.name || '').trim(),
      phone: String(body.phone || user.phone || '').trim(),
      address: String(body.address || '').trim(),
      systemSize: String(body.systemSize || '').trim(),
      notes: String(body.notes || '').trim(),
      userId: user.id, createdAt: new Date().toISOString(),
    };
    if (!db.energyRequests) db.energyRequests = [];
    db.energyRequests.push(item); await saveDb();
    notifyAdmin('Energy request', item.id, [
      'Customer: ' + (user.name || '') + ' (' + user.email + ')',
      'Product: ' + item.product,
      'System size: ' + (item.systemSize || 'not given'),
    ]);
    return sendJson(res, 201, { ok: true, request: item, note: 'Energy request saved in your dashboard — request only, no payment taken, no live ordering.' });
  }
  if (method === 'GET' && url.pathname === '/api/energy-requests') {
    return sendJson(res, 200, { requests: own(db.energyRequests || []) });
  }
  // Family Support — request only. No fee is charged, no payment is
  // promised and no amount is ever offered. A family asks for support,
  // Robert reviews it in the Admin Panel, and the status is tracked
  // (Received → Reviewing → Approved / Declined). The admin contact
  // email is shown on the site; an admin alert email is also sent to
  // Robert when a request is placed (see notifyAdmin).
  if (method === 'POST' && url.pathname === '/api/family-support') {
    const body = await readBody(req);
    const parentName = String(body.parentName || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const phone = String(body.phone || '').trim();
    const childrenCount = parseInt(body.childrenCount, 10);
    const childrenAges = String(body.childrenAges || '').trim();
    const city = String(body.city || '').trim();
    const state = String(body.state || '').trim();
    if (!parentName) return sendJson(res, 400, { error: 'Enter the parent or guardian name.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return sendJson(res, 400, { error: 'Enter a valid email address.' });
    if (!phone) return sendJson(res, 400, { error: 'Enter a phone number.' });
    if (!childrenCount || childrenCount < 1 || childrenCount > 30) return sendJson(res, 400, { error: 'Enter the number of children (1 or more).' });
    if (!childrenAges) return sendJson(res, 400, { error: 'Enter the children\u2019s ages.' });
    if (!city || !state) return sendJson(res, 400, { error: 'Enter your city and state.' });
    const item = {
      id: uid('FAM'), parentName, email, phone, childrenCount, childrenAges, city, state,
      idType: String(body.idType || '').trim(),
      notes: String(body.notes || '').trim(),
      status: 'Received', userId: user.id, createdAt: new Date().toISOString(),
    };
    if (!db.familySupportRequests) db.familySupportRequests = [];
    db.familySupportRequests.push(item); await saveDb();
    // Admin alert carries only the reference, name, city/state, number
    // of children and status — no other personal details.
    notifyAdmin('Family Support request', item.id, [
      'Parent/guardian: ' + item.parentName,
      'City/state: ' + item.city + ', ' + item.state,
      'Children: ' + item.childrenCount,
      'Status: Received',
    ]);
    return sendJson(res, 201, { ok: true, request: item, reference: item.id, note: 'Family Support request saved — request only. No payment is promised and no fee is charged. Robert reviews it and updates the status, which you can follow in your dashboard. Questions: teslamotoroffical@gmail.com.' });
  }
  if (method === 'GET' && url.pathname === '/api/family-support') {
    return sendJson(res, 200, { requests: own(db.familySupportRequests || []).map(userFamilySupport) });
  }
  // Tesla Energy checkout — a full checkout like a car order, saved as
  // an order in the dashboard (so receipt upload and the Admin Panel
  // work exactly as for cars). Prices come from the server catalog
  // only — the client never sets the price. The 30% down payment and
  // its 3 strategies apply, same as for cars. Estimates are labelled
  // as estimates on the site; no live card payment is processed.
  if (method === 'POST' && url.pathname === '/api/energy-orders') {
    const body = await readBody(req);
    const product = findEnergy(String(body.productId || ''));
    if (!product) return sendJson(res, 400, { error: 'Choose an Energy product.' });
    const strategy = ['full_upfront', 'split_instalments', 'smaller_initial'].includes(body.downPaymentStrategy) ? body.downPaymentStrategy : 'full_upfront';
    const breakdown = downPaymentBreakdown(product.price, strategy);
    const order = {
      id: uid('TSL'), modelId: 'energy-' + product.id, modelName: 'Tesla Energy — ' + product.name, trim: 'Standard', price: product.price,
      originalPrice: product.price, preorder: false, paymentMethod: String(body.paymentMethod || ''),
      paymentReference: String(body.paymentReference || ''), billingName: String(body.billingName || ''),
      deliveryAddress: String(body.deliveryAddress || ''), phone: String(body.phone || ''),
      downPaymentStrategy: strategy, downPayment: breakdown.downPayment, downPaymentDueNow: breakdown.dueNow,
      downPaymentRemaining: breakdown.remainingDownPayment, balanceAfterDownPayment: breakdown.balanceAfterDownPayment,
      instalments: breakdown.instalments, status: 'Order placed - payment being verified', receipt: null,
      userId: user.id, createdAt: new Date().toISOString(),
    };
    db.orders.push(order); await saveDb();
    notifyAdmin('Energy order', order.id, [
      'Customer: ' + (user.name || '') + ' (' + user.email + ')',
      'Product: ' + order.modelName,
      'Price: ' + money(order.price) + ' (estimate)',
      'Payment method: ' + (order.paymentMethod || 'not given'),
      'Down payment due now: ' + money(order.downPaymentDueNow),
    ]);
    return sendJson(res, 201, { ok: true, order, orderNumber: order.id, message: 'Energy order saved.' });
  }
  if (method === 'POST' && url.pathname === '/api/orders') {
    const body = await readBody(req);
    const model = findModel(body.modelId);
    const trim = findTrim(model, body.trim);
    if (!model || !trim) return sendJson(res, 400, { error: 'Choose a model and trim.' });
    const strategy = ['full_upfront', 'split_instalments', 'smaller_initial'].includes(body.downPaymentStrategy) ? body.downPaymentStrategy : 'full_upfront';
    const breakdown = downPaymentBreakdown(trim.price, strategy);
    const isPreorder = model.id === 'roadster' && body.preorder === true;
    const order = {
      id: uid('TSL'), modelId: model.id, modelName: model.name, trim: trim.name, price: trim.price,
      originalPrice: trim.originalPrice, preorder: isPreorder, paymentMethod: String(body.paymentMethod || ''),
      paymentReference: String(body.paymentReference || ''), billingName: String(body.billingName || ''),
      deliveryAddress: String(body.deliveryAddress || ''), phone: String(body.phone || ''),
      downPaymentStrategy: strategy, downPayment: breakdown.downPayment, downPaymentDueNow: breakdown.dueNow,
      downPaymentRemaining: breakdown.remainingDownPayment, balanceAfterDownPayment: breakdown.balanceAfterDownPayment,
      instalments: breakdown.instalments, status: 'Order placed - payment being verified', receipt: null,
      userId: user.id, createdAt: new Date().toISOString(),
    };
    db.orders.push(order); await saveDb();
    notifyAdmin(isPreorder ? 'Roadster pre-order' : 'Car order', order.id, [
      'Customer: ' + (user.name || '') + ' (' + user.email + ')',
      'Car: ' + order.modelName + ' — ' + order.trim,
      'Price: ' + money(order.price),
      'Payment method: ' + (order.paymentMethod || 'not given'),
      'Down payment due now: ' + money(order.downPaymentDueNow),
    ]);
    return sendJson(res, 201, { ok: true, order, orderNumber: order.id, message: isPreorder ? 'Pre-order saved.' : 'Order saved.' });
  }
  if (method === 'GET' && url.pathname === '/api/orders') return sendJson(res, 200, { orders: own(db.orders) });
  if (method === 'POST' && /^\/api\/orders\/[^/]+\/receipt$/.test(url.pathname)) {
    const orderId = parts[2];
    const order = db.orders.find((o) => o.id === orderId && o.userId === user.id);
    if (!order) return sendJson(res, 404, { error: 'Order not found.' });
    return saveReceipt(req, res, order, 'order');
  }
  if (method === 'POST' && url.pathname === '/api/stock-requests') {
    const body = await readBody(req);
    const item = { id: uid('STK'), symbol: String(body.symbol || '').toUpperCase(), kind: String(body.kind || 'stock'), amount: Number(body.amount) || 0, priceAtRequest: Number(body.priceAtRequest) || null, userId: user.id, createdAt: new Date().toISOString() };
    if (!['TSLA', 'BTC', 'ETH', 'SOL'].includes(item.symbol) || item.amount <= 0) return sendJson(res, 400, { error: 'Choose TSLA, BTC, ETH or SOL and an amount above 0.' });
    db.stockRequests.push(item); await saveDb();
    notifyAdmin('Stock/token request', item.id, [
      'Customer: ' + (user.name || '') + ' (' + user.email + ')',
      'Symbol: ' + item.symbol + ' (' + item.kind + ')',
      'Amount: ' + money(item.amount),
      'Price at request: ' + (item.priceAtRequest != null ? money(item.priceAtRequest) : 'not given'),
    ]);
    return sendJson(res, 201, { ok: true, request: item, note: 'Request only - no live trade, no money taken.' });
  }
  if (method === 'POST' && url.pathname === '/api/investments') {
    const body = await readBody(req);
    const plan = PLANS.find((p) => p.id === body.planId);
    const amount = Number(body.amount);
    if (!plan) return sendJson(res, 400, { error: 'Choose an investment plan.' });
    if (!amount || amount < plan.minAmount) return sendJson(res, 400, { error: 'Amount must be at least $' + plan.minAmount + ' for ' + plan.name + '.' });
    const item = { id: uid('INV'), planId: plan.id, planName: plan.name, amount, duration: String(body.duration || ''), userId: user.id, createdAt: new Date().toISOString() };
    db.investments.push(item); await saveDb();
    notifyAdmin('Investment request', item.id, [
      'Customer: ' + (user.name || '') + ' (' + user.email + ')',
      'Plan: ' + item.planName,
      'Amount: ' + money(item.amount),
      'Duration: ' + (item.duration || 'not given'),
    ]);
    return sendJson(res, 201, { ok: true, request: item, note: 'Request only - no investment is made, no money is taken, returns are never guaranteed.' });
  }
  if (method === 'POST' && url.pathname === '/api/subscriptions') {
    const body = await readBody(req);
    const period = body.period === 'annual' ? 'annual' : 'monthly';
    const price = period === 'annual' ? 50 : 5;
    const sub = { id: uid('SP'), period, price, paymentMethod: String(body.paymentMethod || ''), paymentReference: String(body.paymentReference || ''), status: 'Subscription request saved', receipt: null, userId: user.id, createdAt: new Date().toISOString() };
    db.subscriptions.push(sub); await saveDb();
    notifyAdmin('Super Plus subscription', sub.id, [
      'Customer: ' + (user.name || '') + ' (' + user.email + ')',
      'Period: ' + sub.period,
      'Price: ' + money(sub.price),
      'Payment method: ' + (sub.paymentMethod || 'not given'),
    ]);
    return sendJson(res, 201, { ok: true, subscription: sub, reference: sub.id });
  }
  if (method === 'POST' && /^\/api\/subscriptions\/[^/]+\/receipt$/.test(url.pathname)) {
    const sub = db.subscriptions.find((s) => s.id === parts[2] && s.userId === user.id);
    if (!sub) return sendJson(res, 404, { error: 'Subscription not found.' });
    return saveReceipt(req, res, sub, 'subscription');
  }
  if (method === 'GET' && url.pathname === '/api/settings') return sendJson(res, 200, { settings: db.settings[user.id] || { securityGuard: false, twoFA: false, signInMethod: 'password' } });
  if (method === 'PUT' && url.pathname === '/api/settings') {
    const body = await readBody(req);
    db.settings[user.id] = { securityGuard: !!body.securityGuard, twoFA: !!body.twoFA, signInMethod: ['password', 'face', 'fingerprint'].includes(body.signInMethod) ? body.signInMethod : 'password', updatedAt: new Date().toISOString() };
    await saveDb();
    return sendJson(res, 200, { ok: true, settings: db.settings[user.id] });
  }
  if (method === 'POST' && url.pathname === '/api/donations') {
    const body = await readBody(req);
    const cause = String(body.cause || '');
    if (!['orphanage', 'sick', 'hungry'].includes(cause)) return sendJson(res, 400, { error: 'Choose a cause.' });
    const item = { id: uid('DON'), cause, amount: Number(body.amount) || 0, note: String(body.note || ''), userId: user.id, createdAt: new Date().toISOString() };
    db.donations.push(item); await saveDb();
    notifyAdmin('Donation request', item.id, [
      'Customer: ' + (user.name || '') + ' (' + user.email + ')',
      'Cause: ' + item.cause,
      'Amount: ' + money(item.amount),
    ]);
    return sendJson(res, 201, { ok: true, donation: item, note: 'Request saved - no payment is taken on this site.' });
  }
  if (method === 'POST' && url.pathname === '/api/saved-cars') {
    const body = await readBody(req);
    const model = findModel(body.modelId);
    if (!model) return sendJson(res, 400, { error: 'Choose a model.' });
    const item = { id: uid('SAV'), modelId: model.id, modelName: model.name, userId: user.id, createdAt: new Date().toISOString() };
    db.savedCars.push(item); await saveDb();
    return sendJson(res, 201, { ok: true, saved: item });
  }
  return sendJson(res, 404, { error: 'unknown API route' });
}

async function saveReceipt(req, res, record, kind) {
  const body = await readBody(req, 10 * 1024 * 1024);
  const data = String(body.dataBase64 || '');
  const buf = data ? Buffer.from(data, 'base64') : Buffer.alloc(0);
  if (!buf.length || buf.length > MAX_RECEIPT_BYTES) return sendJson(res, 400, { error: 'Upload a receipt or proof (image or PDF, up to 8 MB).' });
  const mime = String(body.mimeType || '');
  if (!/^(image\/|application\/pdf)/.test(mime)) return sendJson(res, 400, { error: 'Receipt must be an image or a PDF.' });
  fs.mkdirSync(RECEIPTS_DIR, { recursive: true });
  const ext = mime === 'application/pdf' ? 'pdf' : mime.split('/')[1].replace(/[^a-z0-9]/gi, '') || 'bin';
  const filename = record.id + '-' + Date.now() + '.' + ext;
  fs.writeFileSync(path.join(RECEIPTS_DIR, filename), buf);
  const receipt = { filename, mimeType: mime, sizeBytes: buf.length, uploadedAt: new Date().toISOString() };
  record.receipt = receipt;
  record.status = kind === 'order' ? 'Receipt uploaded - payment being verified' : 'Receipt uploaded - subscription payment being verified';
  db.receipts.push({ id: record.id, kind, ...receipt }); await saveDb();
  notifyAdmin('Payment receipt uploaded', record.id, [
    'Record type: ' + kind,
    'Receipt file: ' + filename,
    'Receipt type: ' + mime,
    'Amount/payment status: submitted for manual verification',
  ]);
  return sendJson(res, 200, { ok: true, receipt });
}

// ---- Server ----
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (url.pathname.startsWith('/api/')) { await handleApi(req, res, url); return; }
    let filePath = path.join(PUBLIC_DIR, decodeURIComponent(url.pathname));
    if (url.pathname === '/' || url.pathname === '') filePath = path.join(PUBLIC_DIR, 'index.html');
    const resolved = path.resolve(filePath);
    if (!resolved.startsWith(path.resolve(PUBLIC_DIR))) return sendJson(res, 403, { error: 'forbidden' });
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) filePath = path.join(resolved, 'index.html');
    else if (!fs.existsSync(resolved)) filePath = path.join(PUBLIC_DIR, 'index.html');
    serveFile(res, filePath);
  } catch (e) {
    console.error('[tesla-app]', e);
    if (!res.headersSent) sendJson(res, 500, { error: e.message || 'server error' });
  }
});
initStore().then(() => {
  server.listen(PORT, HOST, () => console.log('[tesla-app] listening on http://' + HOST + ':' + PORT));
});