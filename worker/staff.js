import { CUSTOMER_COLUMNS, LOYALTY_ROUTES, LOYALTY_SCHEMA, handleLoyalty } from './loyalty.js';
import { ITEM_COLUMNS } from './inventorySales.js';
import { INVENTORY_ROUTES, INVENTORY_SCHEMA, handleInventory } from './inventory.js';
import { PURCHASE_ROUTES, PURCHASE_SCHEMA, handlePurchases } from './purchases.js';
import { TILL_ROUTES, TILL_SCHEMA, handleTillChecks } from './tillAudit.js';
import { DRIVE_ROUTES, DRIVE_SCHEMA, handleDriveInvoices } from './driveInvoices.js';
import { INTEGRATION_ROUTES, INTEGRATION_SCHEMA, handleIntegrationKeys } from './integrations.js';
import { SHEET_ROUTES, SHEET_SCHEMA, handleReconcile } from './expenseSheet.js';
import { ISSUE_ROUTES, handleIssues } from './issues.js';
import { TOPAY_ROUTES, handleToPay } from './toPay.js';
import { SUPPLIER_ROUTES, handleSuppliers } from './suppliers.js';
import { PRODUCT_COST_ROUTES, handleProductCosts } from './productCosts.js';
// Staff side of the site: accounts and roles, shifts and
// clock-in / clock-out with a location check. Stored in the D1 database "DB";
// receipt photos go to the KV namespace "DATA".
//
// Roles (one person can have several):
//   owner      everything: reports, accounts, accounting, schedule, attendance, salaries, settings
//   accountant accounting records, sales reports, net profit, salaries
//   expenses   records spending and sees what they recorded
//   manager    adds/removes baristas, plans shifts, sees and corrects attendance, salaries
//   barista    sees their own shifts, clocks in and out at the café
import { PLANNER_ROUTES, handlePlanner } from './planner.js';
import { EMAIL_ROUTES, PUBLIC_EMAIL_ROUTES, handleEmail, handlePublicEmail, notify, sendMany, sendWelcome } from './email.js';
import { TEAM_ROUTES, TEAM_SCHEMA, handleTeam } from './team.js';
import { ACCOUNTING_ROUTES, ACCOUNTING_SCHEMA, DEFAULT_ACCOUNTS, EXPENSE_COLUMNS, handleAccounting } from './accounting.js';
import { COOKIE, SESSION_DAYS, hashPassword, newToken, readCookie, sessionCookie, sha256Hex, verifyPassword } from './auth.js';

export const ROLES = ['owner', 'accountant', 'manager', 'barista', 'viewer'];
const TZ_OFFSET_MIN = 180; // Türkiye is UTC+3 all year (no daylight saving since 2016)
const MAX_RECEIPT_BYTES = 4 * 1024 * 1024;
const MAX_OPEN_HOURS = 16; // an open clock-in older than this counts as "forgot to clock out"
const MAX_GPS_ACCURACY_M = 150;

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL, roles TEXT NOT NULL, pass TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, rate REAL,
    phone TEXT, color TEXT, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS categories (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    stock INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS expenses (id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, created_at TEXT NOT NULL,
    user_id INTEGER NOT NULL, category_id INTEGER NOT NULL, amount REAL NOT NULL, reason TEXT, receipt TEXT,
    payment TEXT, deleted INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS expenses_date ON expenses(date)`,
  `CREATE TABLE IF NOT EXISTS fixed_costs (id INTEGER PRIMARY KEY AUTOINCREMENT, month TEXT NOT NULL, item TEXT NOT NULL,
    amount REAL NOT NULL, note TEXT, source TEXT, created_at TEXT NOT NULL, user_id INTEGER)`,
  `CREATE INDEX IF NOT EXISTS fixed_month ON fixed_costs(month)`,
  `CREATE TABLE IF NOT EXISTS shifts (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, date TEXT NOT NULL,
    start TEXT NOT NULL, end TEXT NOT NULL, note TEXT, created_by INTEGER, created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS shifts_date ON shifts(date)`,
  `CREATE TABLE IF NOT EXISTS attendance (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL,
    in_at TEXT NOT NULL, in_lat REAL, in_lng REAL, in_acc REAL, in_dist REAL,
    out_at TEXT, out_lat REAL, out_lng REAL, out_acc REAL, out_dist REAL,
    note TEXT, edited_by INTEGER, edited_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS attendance_in ON attendance(in_at)`,
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, user_id INTEGER, action TEXT NOT NULL, detail TEXT)`,
  `CREATE TABLE IF NOT EXISTS password_links (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL, kind TEXT NOT NULL)`,
];
// [name, stock]: stock = ingredients / goods for sale, already counted in the recipe costs (COGS)
const DEFAULT_CATEGORIES = [['Coffee beans', 1], ['Milk & dairy', 1], ['Cups & packaging', 1], ['Syrups & sauces', 1],
  ['Pastries & food supplies', 1], ['Water', 1], ['Cleaning supplies', 0], ['Repairs & maintenance', 0], ['Transport', 0],
  ['Marketing', 0], ['Other', 0]];

/** Database calls from far away (another country) can fail now and then with a network error: try again (3 times). */
const TRANSIENT = /D1_ERROR|network|connection|timed? ?out|overloaded|reset|unavailable|internal error|try again|storage/i;
async function retry(fn, tries = 3) {
  for (let i = 1; ; i++) {
    try { return await fn(); } catch (e) {
      if (i >= tries || e instanceof HttpError || !TRANSIENT.test(String(e?.message || e))) throw e;
      await new Promise((r) => setTimeout(r, 150 * i));
    }
  }
}

// Only a "done" flag is shared between requests, never the work itself: a promise started by one request cannot be
// awaited by another in Cloudflare Workers ("This promise was created by a request that has since ended"), which
// broke signing in when the first request on a fresh server was cancelled. Two requests may both run it: it is safe twice.
let schemaDone = false;
async function ensureSchema(db) {
  if (schemaDone) return;
  await retry(() => ensureSchemaOnce(db));
  schemaDone = true;
}
async function ensureSchemaOnce(db) {
  {
    await (async () => {
      await db.batch([...SCHEMA, ...ACCOUNTING_SCHEMA, ...TEAM_SCHEMA, ...INVENTORY_SCHEMA, ...LOYALTY_SCHEMA, ...PURCHASE_SCHEMA, ...TILL_SCHEMA, ...DRIVE_SCHEMA, ...INTEGRATION_SCHEMA, ...SHEET_SCHEMA].map((s) => db.prepare(s)));
      // columns added after the first release
      const cols = [['users', ['email TEXT', 'must_change INTEGER NOT NULL DEFAULT 0', 'pay_type TEXT', 'monthly_salary REAL', "lang TEXT NOT NULL DEFAULT 'en'", 'start_date TEXT']], ['expenses', EXPENSE_COLUMNS], ['inventory_items', ITEM_COLUMNS], ['customers', CUSTOMER_COLUMNS]];
      for (const [table, list] of cols) {
        const have = new Set((await db.prepare(`PRAGMA table_info(${table})`).all()).results.map((c) => c.name));
        for (const col of list) if (!have.has(col.split(' ')[0])) await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${col}`).run();
      }
      // role names used before: scheduler -> manager, expenses -> accountant
      await db.prepare("UPDATE users SET roles = REPLACE(REPLACE(roles, 'scheduler', 'manager'), 'expenses', 'accountant') WHERE roles LIKE '%scheduler%' OR roles LIKE '%expenses%'").run();
      const accs = await db.prepare('SELECT COUNT(*) AS n FROM money_accounts').first();
      if (!accs.n) {
        const now = new Date().toISOString();
        await db.batch(DEFAULT_ACCOUNTS.map(([name, type]) => db.prepare('INSERT OR IGNORE INTO money_accounts (name, type, created_at) VALUES (?, ?, ?)').bind(name, type, now)));
      }
      const { n } = await db.prepare('SELECT COUNT(*) AS n FROM categories').first();
      if (!n) {
        const now = new Date().toISOString();
        await db.batch(DEFAULT_CATEGORIES.map(([c, stock]) => db.prepare('INSERT OR IGNORE INTO categories (name, stock, created_at) VALUES (?, ?, ?)').bind(c, stock, now)));
      }
    })();
  }
}

// ---------- helpers ----------
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new HttpError(status, msg); };
const json = (obj, status = 200, headers = {}) => new Response(JSON.stringify(obj), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
});
const nowIso = () => new Date().toISOString();
/** Local (Türkiye) date and time for a UTC instant. */
export function localParts(iso = nowIso()) {
  const d = new Date(new Date(iso).getTime() + TZ_OFFSET_MIN * 60000).toISOString();
  return { date: d.slice(0, 10), time: d.slice(11, 16), month: d.slice(0, 7) };
}
/** UTC ISO for a local date + HH:MM. */
const localToIso = (date, hhmm) => new Date(new Date(`${date}T${hhmm}:00Z`).getTime() - TZ_OFFSET_MIN * 60000).toISOString();
const addDaysIso = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const isMonth = (s) => typeof s === 'string' && /^\d{4}-\d{2}$/.test(s);
const isTime = (s) => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const str = (v, max = 300) => (v == null ? '' : String(v).trim().slice(0, max));
// accepts 1250.5, 1,250.50 and Turkish 1.250,50
const money = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) / 100 : NaN;
  let t = String(v ?? '').replace(/[^\d.,-]/g, '');
  if (!t) return NaN;
  if (t.includes(',') && t.lastIndexOf(',') > t.lastIndexOf('.')) t = t.replace(/\./g, '').replace(',', '.');
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, ''); // 12.500 = twelve thousand five hundred
  else t = t.replace(/,/g, '');
  const n = Number(t);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN;
};
const cleanEmail = (v) => {
  const e = str(v, 120).toLowerCase();
  if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) fail(400, 'The email address does not look right.');
  return e || null;
};
const rolesOf = (u) => (u?.roles || '').split(',').filter(Boolean);
const has = (u, ...roles) => { const r = rolesOf(u); return r.includes('owner') || roles.some((x) => r.includes(x)); };
const need = (u, ...roles) => { if (!u) fail(401, 'Please sign in.'); if (roles.length && !has(u, ...roles)) fail(403, 'Your account cannot do this.'); };

/** Distance in metres between two points (haversine). */
export function distanceM(a, b) {
  const R = 6371000, rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

const publicUser = (u) => u && ({
  id: u.id, username: u.username, name: u.name, roles: rolesOf(u), active: !!u.active,
  rate: u.rate, pay_type: u.pay_type || null, monthly_salary: u.monthly_salary ?? null, start_date: u.start_date || null, phone: u.phone || '', color: u.color || '', email: u.email || '', mustChange: !!u.must_change, lang: u.lang || 'en', created_at: u.created_at,
});

async function audit(db, user, action, detail) {
  await db.prepare('INSERT INTO audit (at, user_id, action, detail) VALUES (?, ?, ?, ?)')
    .bind(nowIso(), user?.id ?? null, action, typeof detail === 'string' ? detail : JSON.stringify(detail)).run();
}

async function body(request) {
  try { return await request.json(); } catch { fail(400, 'The request was not valid.'); }
}

// Mariam Coffee Shop's pin on Google Maps, used until the owner saves another location in Settings
const DEFAULT_SITE = { lat: 41.1236348, lng: 28.7777111, radius: 100, name: 'Mariam Coffee Shop', isDefault: true };
const siteOf = async (db) => (await getSetting(db, 'site')) || DEFAULT_SITE;

async function getSetting(db, key, fallback = null) {
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
  return row ? JSON.parse(row.value) : fallback;
}
async function setSetting(db, key, value) {
  await db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(key, JSON.stringify(value)).run();
}

/** The signed-in user for this request, or null. */
export async function currentUser(request, env) {
  if (!env.DB) return null;
  await ensureSchema(env.DB);
  const token = readCookie(request, COOKIE);
  if (!token) return null;
  const u = await retry(() => env.DB.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND s.expires > ? AND u.active = 1`).bind(token, Date.now()).first());
  return u || null;
}
export const isOwner = (u) => !!u && rolesOf(u).includes('owner');

// ---------- accounts ----------
async function login(request, env, passwordOk) {
  const db = env.DB;
  const { username, password } = await body(request);
  const uname = str(username, 60).toLowerCase();
  if (!uname || !password) fail(400, 'Enter your username and password.');
  let u = await retry(() => db.prepare('SELECT * FROM users WHERE username = ?').bind(uname).first());
  if (!u) {
    // First start: no accounts yet -> "owner" + the existing upload password creates the owner account.
    const { n } = await db.prepare('SELECT COUNT(*) AS n FROM users').first();
    if (!n && uname === 'owner' && (await passwordOk(env, password))) {
      await db.prepare('INSERT INTO users (username, name, roles, pass, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind('owner', 'Owner', 'owner', await hashPassword(password), nowIso()).run();
      u = await db.prepare('SELECT * FROM users WHERE username = ?').bind('owner').first();
      await audit(db, u, 'account.bootstrap', 'Owner account created at first sign-in');
    }
  }
  if (!u || !u.active || !(await verifyPassword(String(password), u.pass))) {
    await new Promise((r) => setTimeout(r, 400));
    fail(401, 'Wrong username or password.');
  }
  const token = newToken();
  await retry(() => db.prepare('INSERT OR IGNORE INTO sessions (token, user_id, expires) VALUES (?, ?, ?)').bind(token, u.id, Date.now() + SESSION_DAYS * 86400000).run());
  // tidying old sessions must never stop a sign-in
  await db.prepare('DELETE FROM sessions WHERE expires < ?').bind(Date.now()).run().catch(() => {});
  return json({ user: publicUser(u) }, 200, { 'set-cookie': sessionCookie(token, SESSION_DAYS * 86400, new URL(request.url).hostname) });
}

async function logout(request, env) {
  const token = readCookie(request, COOKIE);
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
  const res = json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0, new URL(request.url).hostname) });
  res.headers.append('set-cookie', sessionCookie('', 0)); // the older cookie of this address only
  return res;
}

async function changeOwnPassword(request, env, me) {
  const { current, next } = await body(request);
  if (!(await verifyPassword(String(current || ''), me.pass))) fail(400, 'Your current password is not right.');
  if (!next || String(next).length < 6) fail(400, 'The new password needs at least 6 characters.');
  if (String(next) === String(current)) fail(400, 'Choose a password different from the one you were given.');
  await env.DB.prepare('UPDATE users SET pass = ?, must_change = 0 WHERE id = ?').bind(await hashPassword(String(next)), me.id).run();
  await audit(env.DB, me, 'account.password', 'Changed own password');
  return json({ ok: true });
}

/** Owner manages every account; a scheduler manages barista-only accounts. */
function canManage(me, target, roles) {
  if (isOwner(me)) return true;
  if (!has(me, 'manager')) return false;
  const onlyBarista = (r) => r.length > 0 && r.every((x) => x === 'barista');
  return (!target || onlyBarista(rolesOf(target))) && (!roles || onlyBarista(roles));
}

async function users(request, env, me, id) {
  const db = env.DB;
  if (request.method === 'GET') {
    need(me, 'manager', 'accountant');
    const { results } = await db.prepare('SELECT * FROM users ORDER BY active DESC, name COLLATE NOCASE').all();
    // owner and accountants see everyone with pay; a manager sees the baristas, without pay
    const fin = has(me, 'accountant');
    return json({ users: results.filter((u) => fin || rolesOf(u).includes('barista')).map((u) => (fin ? publicUser(u) : { ...publicUser(u), rate: null, pay_type: null, monthly_salary: null })) });
  }
  const b = await body(request);
  // pay is set by the owner or an accountant only
  if (!has(me, 'accountant')) { delete b.rate; delete b.pay_type; delete b.monthly_salary; delete b.start_date; }
  const roles = b.roles ? [...new Set(b.roles)].filter((r) => ROLES.includes(r)) : null;
  const target = id ? await db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first() : null;
  if (id && !target) fail(404, 'That account does not exist.');
  if (!canManage(me, target, roles)) fail(403, 'Your account cannot change this person.');
  const rate = b.rate === '' || b.rate == null ? null : money(b.rate);
  if (rate != null && (Number.isNaN(rate) || rate < 0)) fail(400, 'The hourly rate is not a number.');
  const color = /^#[0-9a-f]{6}$/i.test(b.color || '') ? b.color : null;
  const payType = ['hourly', 'monthly'].includes(b.pay_type) ? b.pay_type : null;
  const salary = b.monthly_salary === '' || b.monthly_salary == null ? null : money(b.monthly_salary);
  if (salary != null && (Number.isNaN(salary) || salary < 0)) fail(400, 'The monthly salary is not a number.');

  if (request.method === 'POST' && !id) {
    const username = str(b.username, 40).toLowerCase();
    if (!/^[a-z0-9._-]{3,40}$/.test(username)) fail(400, 'Username: 3–40 letters or numbers (no spaces).');
    if (!str(b.name, 80)) fail(400, 'Enter the person’s name.');
    if (!roles?.length) fail(400, 'Choose at least one role.');
    if (!b.password || String(b.password).length < 6) fail(400, 'The password needs at least 6 characters.');
    const exists = await db.prepare('SELECT id FROM users WHERE username = ?').bind(username).first();
    if (exists) fail(400, 'That username is taken.');
    // a password chosen by someone else must be changed at the first sign-in
    const r = await db.prepare('INSERT INTO users (username, name, roles, pass, rate, phone, color, email, pay_type, monthly_salary, must_change, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)')
      .bind(username, str(b.name, 80), roles.join(','), await hashPassword(String(b.password)), rate, str(b.phone, 30), color, cleanEmail(b.email), payType, salary, nowIso()).run();
    await audit(db, me, 'account.create', { username, roles });
    // welcome email with the sign-in details, when the person has an email address
    let emailed = null, emailError = null;
    const email = cleanEmail(b.email);
    if (email && b.sendWelcome !== false) {
      try {
        const h = { getSetting, audit, str };
        await sendWelcome(env, h, { username, name: str(b.name, 80), roles: roles.join(','), email }, String(b.password), new URL(request.url).origin);
        emailed = email;
      } catch (e) { emailError = e.message; }
    }
    return json({ id: r.meta.last_row_id, emailed, emailError });
  }
  if (request.method === 'PATCH' && target) {
    if (target.id === me.id && roles && !roles.includes('owner') && isOwner(me)) fail(400, 'You cannot remove your own owner role.');
    if (target.id === me.id && b.active === false) fail(400, 'You cannot deactivate your own account.');
    const sets = [], vals = [];
    if (b.name != null) { if (!str(b.name, 80)) fail(400, 'Enter the person’s name.'); sets.push('name = ?'); vals.push(str(b.name, 80)); }
    if (roles) { if (!roles.length) fail(400, 'Choose at least one role.'); sets.push('roles = ?'); vals.push(roles.join(',')); }
    if ('rate' in b) { sets.push('rate = ?'); vals.push(rate); }
    if ('phone' in b) { sets.push('phone = ?'); vals.push(str(b.phone, 30)); }
    if ('email' in b) { sets.push('email = ?'); vals.push(cleanEmail(b.email)); }
    if ('color' in b) { sets.push('color = ?'); vals.push(color); }
    if ('pay_type' in b) { sets.push('pay_type = ?'); vals.push(payType); }
    if ('monthly_salary' in b) { sets.push('monthly_salary = ?'); vals.push(salary); }
    // the day they started: paid days off count from it (in the month they joined)
    if ('start_date' in b) { sets.push('start_date = ?'); vals.push(isDate(b.start_date) ? b.start_date : null); }
    if (b.active != null) { sets.push('active = ?'); vals.push(b.active ? 1 : 0); }
    if (b.password) {
      if (String(b.password).length < 6) fail(400, 'The password needs at least 6 characters.');
      sets.push('pass = ?'); vals.push(await hashPassword(String(b.password)));
      if (target.id !== me.id) sets.push('must_change = 1');
    }
    if (!sets.length) return json({ ok: true });
    const stmts = [db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, target.id)];
    if (b.active === false || b.password) stmts.push(db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(target.id));
    if (b.active === false) stmts.push(db.prepare('DELETE FROM shifts WHERE user_id = ? AND date >= ?').bind(target.id, localParts().date));
    await db.batch(stmts);
    await audit(db, me, 'account.update', { username: target.username, changed: Object.keys(b).filter((k) => k !== 'password').concat(b.password ? ['password'] : []) });
    return json({ ok: true });
  }
  fail(405, 'Not allowed.');
}

// ---------- shifts ----------
async function shifts(request, env, me, id) {
  const db = env.DB;
  const url = new URL(request.url);
  if (request.method === 'GET') {
    need(me, 'barista', 'manager');
    const today = localParts().date;
    const from = isDate(url.searchParams.get('from')) ? url.searchParams.get('from') : addDaysIso(today, -7);
    const to = isDate(url.searchParams.get('to')) ? url.searchParams.get('to') : addDaysIso(today, 28);
    const all = has(me, 'manager');
    const { results } = await db.prepare(`SELECT s.*, u.name AS user_name, u.color FROM shifts s JOIN users u ON u.id = s.user_id
      WHERE s.date >= ? AND s.date <= ?${all ? '' : ' AND s.user_id = ?'} ORDER BY s.date, s.start`).bind(...[from, to, ...(all ? [] : [me.id])]).all();
    return json({ shifts: results, from, to });
  }
  need(me, 'manager');
  const check = async (s) => {
    if (!isDate(s.date)) fail(400, 'Choose a date for the shift.');
    if (!isTime(s.start) || !isTime(s.end)) fail(400, 'Enter start and end times like 08:00.');
    if (s.start === s.end) fail(400, 'The shift starts and ends at the same time.');
    const u = await db.prepare('SELECT id, roles, active FROM users WHERE id = ?').bind(Number(s.user_id)).first();
    if (!u || !u.active || !rolesOf(u).includes('barista')) fail(400, 'Choose an active barista.');
    return { user_id: u.id, date: s.date, start: s.start, end: s.end, note: str(s.note, 120) };
  };
  if (request.method === 'POST' && !id) {
    const b = await body(request);
    const list = Array.isArray(b.shifts) ? b.shifts : [b];
    if (list.length > 500) fail(400, 'Too many shifts at once (limit 500).');
    const clean = [];
    for (const s of list) clean.push(await check(s));
    const now = nowIso();
    const stmts = clean.map((s) => db.prepare('INSERT INTO shifts (user_id, date, start, end, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(s.user_id, s.date, s.start, s.end, s.note, me.id, now));
    if (b.replaceRange && isDate(b.replaceRange.from) && isDate(b.replaceRange.to)) {
      stmts.unshift(db.prepare('DELETE FROM shifts WHERE date >= ? AND date <= ?').bind(b.replaceRange.from, b.replaceRange.to));
    }
    if (stmts.length) await db.batch(stmts);
    await audit(db, me, 'shift.create', { count: clean.length });
    return json({ ok: true, count: clean.length });
  }
  if (request.method === 'PATCH' && id) {
    const s = await check(await body(request));
    await db.prepare('UPDATE shifts SET user_id = ?, date = ?, start = ?, end = ?, note = ? WHERE id = ?').bind(s.user_id, s.date, s.start, s.end, s.note, id).run();
    await audit(db, me, 'shift.update', { id, ...s });
    return json({ ok: true });
  }
  if (request.method === 'DELETE' && id) {
    await db.prepare('DELETE FROM shifts WHERE id = ?').bind(id).run();
    await audit(db, me, 'shift.delete', { id });
    return json({ ok: true });
  }
  if (request.method === 'DELETE') {
    const from = url.searchParams.get('from'), to = url.searchParams.get('to');
    if (!isDate(from) || !isDate(to)) fail(400, 'Choose the dates to clear.');
    const r = await db.prepare('DELETE FROM shifts WHERE date >= ? AND date <= ?').bind(from, to).run();
    await audit(db, me, 'shift.clear', { from, to, count: r.meta.changes });
    return json({ ok: true, count: r.meta.changes });
  }
  fail(405, 'Not allowed.');
}

// ---------- clock in / out ----------
async function openRecord(db, userId) {
  return db.prepare('SELECT * FROM attendance WHERE user_id = ? AND out_at IS NULL ORDER BY in_at DESC LIMIT 1').bind(userId).first();
}
const isStale = (rec) => rec && Date.now() - Date.parse(rec.in_at) > MAX_OPEN_HOURS * 3600000;

async function clockStatus(env, me) {
  const db = env.DB;
  const site = await siteOf(db);
  const open = await openRecord(db, me.id);
  const today = localParts().date;
  const { results: upcoming } = await db.prepare('SELECT * FROM shifts WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date, start')
    .bind(me.id, addDaysIso(today, -1), addDaysIso(today, 13)).all();
  const { results: recent } = await db.prepare('SELECT * FROM attendance WHERE user_id = ? ORDER BY in_at DESC LIMIT 20').bind(me.id).all();
  return json({
    site: site ? { name: site.name, radius: site.radius, set: true } : { set: false },
    open: open && !isStale(open) ? open : null,
    forgotten: open && isStale(open) ? open : null,
    now: nowIso(), today, upcoming, recent,
  });
}

async function clock(request, env, me, kind) {
  need(me, 'barista');
  const db = env.DB;
  const site = await siteOf(db);
  if (!site) fail(400, 'The owner has not set the café location yet, so clocking in is not possible.');
  const b = await body(request);
  const lat = Number(b.lat), lng = Number(b.lng), acc = Number(b.accuracy);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) fail(400, 'Your location could not be read. Allow location for this site and try again.');
  if (!Number.isFinite(acc) || acc > MAX_GPS_ACCURACY_M) fail(400, `Your phone’s location is not precise enough (±${Math.round(acc) || '?'} m). Turn on precise location / GPS, step near a window and try again.`);
  const dist = Math.round(distanceM({ lat, lng }, site));
  const open = await openRecord(db, me.id);
  const at = nowIso(); // the server's clock, not the phone's
  if (dist > site.radius) {
    await audit(db, me, `clock.${kind}.refused`, { dist, acc: Math.round(acc) });
    fail(403, `You are about ${dist >= 1000 ? (dist / 1000).toFixed(1) + ' km' : dist + ' m'} from ${site.name || 'the café'}. You must be inside the café (within ${site.radius} m) to clock ${kind}.`);
  }
  if (kind === 'in') {
    if (open && !isStale(open)) fail(400, 'You are already clocked in.');
    const r = await db.prepare('INSERT INTO attendance (user_id, in_at, in_lat, in_lng, in_acc, in_dist) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(me.id, at, lat, lng, Math.round(acc), dist).run();
    await audit(db, me, 'clock.in', { id: r.meta.last_row_id, dist });
    return json({ ok: true, at, dist });
  }
  if (!open || isStale(open)) fail(400, 'You are not clocked in.');
  await db.prepare('UPDATE attendance SET out_at = ?, out_lat = ?, out_lng = ?, out_acc = ?, out_dist = ? WHERE id = ?')
    .bind(at, lat, lng, Math.round(acc), dist, open.id).run();
  await audit(db, me, 'clock.out', { id: open.id, dist });
  return json({ ok: true, at, dist });
}

/** Attendance for a period, with each record matched to the shift it belongs to. */
async function attendance(request, env, me, id) {
  const db = env.DB;
  const url = new URL(request.url);
  if (request.method === 'GET') {
    need(me, 'barista', 'manager');
    const all = has(me, 'manager');
    const today = localParts().date;
    const from = isDate(url.searchParams.get('from')) ? url.searchParams.get('from') : addDaysIso(today, -13);
    const to = isDate(url.searchParams.get('to')) ? url.searchParams.get('to') : today;
    const fromIso = localToIso(addDaysIso(from, -1), '00:00'), toIso = localToIso(addDaysIso(to, 1), '23:59');
    const who = all ? [] : [me.id];
    const [rec, sh] = await Promise.all([
      db.prepare(`SELECT a.*, u.name AS user_name FROM attendance a JOIN users u ON u.id = a.user_id
        WHERE a.in_at >= ? AND a.in_at <= ?${all ? '' : ' AND a.user_id = ?'} ORDER BY a.in_at`).bind(fromIso, toIso, ...who).all(),
      db.prepare(`SELECT s.*, u.name AS user_name FROM shifts s JOIN users u ON u.id = s.user_id
        WHERE s.date >= ? AND s.date <= ?${all ? '' : ' AND s.user_id = ?'} ORDER BY s.date, s.start`).bind(from, to, ...who).all(),
    ]);
    const { results: people } = all ? await db.prepare('SELECT id, name, rate, active FROM users').all() : { results: [{ id: me.id, name: me.name, rate: me.rate }] };
    return json({ from, to, now: nowIso(), records: rec.results, shifts: sh.results, people: people.map((p) => ({ id: p.id, name: p.name, rate: has(me, 'accountant') ? p.rate : null })) });
  }
  need(me, 'manager');
  if (request.method === 'POST' && !id) {
    // manual record (e.g. a phone problem); always marked as edited
    const b = await body(request);
    const u = await db.prepare('SELECT id FROM users WHERE id = ?').bind(Number(b.user_id)).first();
    if (!u) fail(400, 'Choose a barista.');
    const inAt = parseLocal(b.in_date, b.in_time, 'clock-in');
    const outAt = b.out_time ? parseLocal(b.out_date || b.in_date, b.out_time, 'clock-out') : null;
    if (outAt && outAt <= inAt) fail(400, 'Clock-out must be after clock-in.');
    const r = await db.prepare('INSERT INTO attendance (user_id, in_at, out_at, note, edited_by, edited_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(u.id, inAt, outAt, str(b.note, 200) || 'Added by hand', me.id, nowIso()).run();
    await audit(db, me, 'attendance.create', { id: r.meta.last_row_id, user_id: u.id, inAt, outAt });
    return json({ ok: true });
  }
  if (request.method === 'PATCH' && id) {
    const b = await body(request);
    const row = await db.prepare('SELECT * FROM attendance WHERE id = ?').bind(id).first();
    if (!row) fail(404, 'Record not found.');
    const inAt = b.in_time ? parseLocal(b.in_date, b.in_time, 'clock-in') : row.in_at;
    const outAt = b.out_time ? parseLocal(b.out_date, b.out_time, 'clock-out') : b.out_time === '' ? null : row.out_at;
    if (outAt && outAt <= inAt) fail(400, 'Clock-out must be after clock-in.');
    if (!str(b.note, 200)) fail(400, 'Write a short reason for the correction.');
    await db.prepare('UPDATE attendance SET in_at = ?, out_at = ?, note = ?, edited_by = ?, edited_at = ? WHERE id = ?')
      .bind(inAt, outAt, str(b.note, 200), me.id, nowIso(), id).run();
    await audit(db, me, 'attendance.update', { id, before: { in: row.in_at, out: row.out_at }, after: { in: inAt, out: outAt }, note: b.note });
    return json({ ok: true });
  }
  if (request.method === 'DELETE' && id) {
    const row = await db.prepare('SELECT * FROM attendance WHERE id = ?').bind(id).first();
    await db.prepare('DELETE FROM attendance WHERE id = ?').bind(id).run();
    await audit(db, me, 'attendance.delete', row || { id });
    return json({ ok: true });
  }
  fail(405, 'Not allowed.');
}
function parseLocal(date, time, what) {
  if (!isDate(date) || !isTime(time)) fail(400, `Enter the ${what} date and time.`);
  return localToIso(date, time);
}

// ---------- clock-time change requests ----------
// A barista asks to change a clock record (or add a missing shift) with a reason; a manager or the owner approves
// (the record is changed, marked with who approved it) or rejects it. Managers and the owner get an email.
//   GET  /api/attendance-requests            mine; a manager / the owner: everyone's (pending first)
//   POST /api/attendance-requests            { attendance_id?, in_date, in_time, out_date?, out_time?, note }
//   POST /api/attendance-requests/<id>       { action: 'approve' | 'reject' | 'cancel', reply? }
const REQ_SCHEMA = `CREATE TABLE IF NOT EXISTS attendance_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL,
  attendance_id INTEGER, in_at TEXT NOT NULL, out_at TEXT, note TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL, decided_by INTEGER, decided_at TEXT, reply TEXT)`;
async function attendanceRequests(request, env, me, sub, h) {
  const db = env.DB;
  need(me);
  await db.prepare(REQ_SCHEMA).run();
  const m = request.method;
  const boss = has(me, 'manager');
  if (m === 'GET') {
    const { results } = await db.prepare(`SELECT r.*, u.name AS user_name, d.name AS decided_name, a.in_at AS cur_in, a.out_at AS cur_out
      FROM attendance_requests r JOIN users u ON u.id = r.user_id LEFT JOIN users d ON d.id = r.decided_by LEFT JOIN attendance a ON a.id = r.attendance_id
      ${boss ? '' : 'WHERE r.user_id = ?'} ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END, r.created_at DESC LIMIT 200`).bind(...(boss ? [] : [me.id])).all();
    return json({ requests: results, canDecide: boss });
  }
  if (m !== 'POST') fail(405, 'Not allowed.');
  const b = await body(request);
  const id = sub && /^\d+$/.test(sub) ? Number(sub) : null;
  if (!id) {
    const note = str(b.note, 300);
    if (!note) fail(400, 'Write why the time should change.');
    const inAt = parseLocal(b.in_date, b.in_time, 'clock-in');
    const outAt = b.out_time ? parseLocal(b.out_date || b.in_date, b.out_time, 'clock-out') : null;
    if (outAt && outAt <= inAt) fail(400, 'Clock-out must be after clock-in.');
    let attId = null;
    if (b.attendance_id) {
      const a = await db.prepare('SELECT id, user_id FROM attendance WHERE id = ?').bind(Number(b.attendance_id)).first();
      if (!a || a.user_id !== me.id) fail(404, 'That clock record is not yours.');
      attId = a.id;
    }
    const r = await db.prepare('INSERT INTO attendance_requests (user_id, attendance_id, in_at, out_at, note, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(me.id, attId, inAt, outAt, note, nowIso()).run();
    await audit(db, me, 'attendance.request', { id: r.meta.last_row_id, attendance_id: attId });
    // tell the managers and the owner
    try {
      const to = (await db.prepare("SELECT email FROM users WHERE active = 1 AND email IS NOT NULL AND email <> '' AND (roles LIKE '%manager%' OR roles LIKE '%owner%') AND id <> ?").bind(me.id).all()).results.map((u) => u.email);
      const t = (iso) => { const x = localParts(iso); return `${x.date} ${x.time}`; };
      if (to.length) await sendMany(env, h, to, `Mariam Coffee: ${me.name} asks to ${attId ? 'change a clock time' : 'add a missing shift'}`,
        `${me.name} asks to ${attId ? 'change a clock record' : 'add a shift'}: in ${t(inAt)}${outAt ? `, out ${t(outAt)}` : ''}.\n\nReason: ${note}\n\nApprove or reject it in Team → Timesheets (Requests):\nhttps://mariamcoffeeshop.com/management/staff`);
    } catch { /* the request is saved anyway */ }
    return json({ ok: true, id: r.meta.last_row_id });
  }
  const r = await db.prepare('SELECT * FROM attendance_requests WHERE id = ?').bind(id).first();
  if (!r) fail(404, 'Request not found.');
  if (r.status !== 'pending') fail(400, 'This request was already ' + r.status + '.');
  if (b.action === 'cancel') {
    if (r.user_id !== me.id) fail(403, 'Only the person who asked can cancel it.');
    await db.prepare("UPDATE attendance_requests SET status = 'cancelled', decided_at = ? WHERE id = ?").bind(nowIso(), id).run();
    return json({ ok: true });
  }
  if (!boss) fail(403, 'Only a manager or the owner can decide.');
  const now = nowIso();
  if (b.action === 'reject') {
    await db.prepare("UPDATE attendance_requests SET status = 'rejected', decided_by = ?, decided_at = ?, reply = ? WHERE id = ?").bind(me.id, now, str(b.reply, 300) || null, id).run();
  } else if (b.action === 'approve') {
    const note = `Request approved by ${me.name}: ${r.note}`.slice(0, 200);
    if (r.attendance_id) {
      const a = await db.prepare('SELECT * FROM attendance WHERE id = ?').bind(r.attendance_id).first();
      if (!a) fail(404, 'The clock record is gone.');
      await db.prepare('UPDATE attendance SET in_at = ?, out_at = ?, note = ?, edited_by = ?, edited_at = ? WHERE id = ?').bind(r.in_at, r.out_at, note, me.id, now, a.id).run();
      await audit(db, me, 'attendance.update', { id: a.id, before: { in: a.in_at, out: a.out_at }, after: { in: r.in_at, out: r.out_at }, request: id });
    } else {
      const x = await db.prepare('INSERT INTO attendance (user_id, in_at, out_at, note, edited_by, edited_at) VALUES (?, ?, ?, ?, ?, ?)').bind(r.user_id, r.in_at, r.out_at, note, me.id, now).run();
      await audit(db, me, 'attendance.create', { id: x.meta.last_row_id, user_id: r.user_id, request: id });
    }
    await db.prepare("UPDATE attendance_requests SET status = 'approved', decided_by = ?, decided_at = ?, reply = ? WHERE id = ?").bind(me.id, now, str(b.reply, 300) || null, id).run();
  } else fail(400, 'Unknown action.');
  return json({ ok: true });
}

// ---------- settings & activity (owner) ----------
async function site(request, env, me) {
  const db = env.DB;
  if (request.method === 'GET') {
    need(me, 'owner');
    return json({ site: await siteOf(db) });
  }
  need(me, 'owner');
  const b = await body(request);
  const lat = Number(b.lat), lng = Number(b.lng), radius = Math.round(Number(b.radius));
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) fail(400, 'The location is not valid.');
  if (!Number.isFinite(radius) || radius < 20 || radius > 2000) fail(400, 'The allowed distance must be between 20 and 2,000 metres.');
  const value = { lat, lng, radius, name: str(b.name, 80) || 'Mariam Coffee', updatedAt: nowIso() };
  await setSetting(db, 'site', value);
  await audit(db, me, 'settings.site', value);
  return json({ site: value });
}

async function activity(request, env, me) {
  need(me, 'owner');
  const { results } = await env.DB.prepare(`SELECT a.*, u.name AS user_name FROM audit a LEFT JOIN users u ON u.id = a.user_id
    ORDER BY a.id DESC LIMIT 300`).all();
  return json({ activity: results });
}

/** The same helpers the routes get, for jobs that run without a request (the hourly Google Drive import).
 *  `body(request)` returns `request.b`. Make sure the tables exist first. */
export async function jobHelpers(env) {
  await ensureSchema(env.DB);
  return { need, has, fail, json, str, money, isDate, isMonth, audit, body: async (r) => r.b || {}, nowIso, localParts, localToIso, isOwner, newToken, getSetting, setSetting, hashPassword };
}

// ---------- router ----------
export async function handleStaff(request, env, path, passwordOk) {
  if (!env.DB) return json({ error: 'The staff database is not configured on this deployment.' }, 503);
  try {
    await ensureSchema(env.DB);
    const seg = path.split('/').filter(Boolean).slice(1); // after "api"
    const [head, sub] = seg;
    const idOf = (v) => (v && /^\d+$/.test(v) ? Number(v) : null);
    const m = request.method;
    if (head === 'login' && m === 'POST') return await login(request, env, passwordOk);
    if (head === 'logout' && m === 'POST') return await logout(request, env);
    const realMe = await currentUser(request, env);
    // a viewer (read only): sees what a manager and the accountant see, and can change nothing but their own password and language
    const viewOnly = !!realMe && rolesOf(realMe).includes('viewer') && !rolesOf(realMe).some((r) => ['owner', 'accountant', 'manager', 'barista'].includes(r));
    if (viewOnly && m !== 'GET' && !(head === 'me' && (sub === 'password' || sub === 'lang'))) return json({ error: 'This account can only view. Ask the owner to make changes.' }, 403);
    const me = viewOnly ? { ...realMe, roles: 'viewer,manager,accountant' } : realMe;
    const h = { need, has, fail, json, str, money, isDate, isMonth, audit, body, nowIso, localParts, localToIso, isOwner, newToken, getSetting, setSetting, hashPassword };
    // no sign-in needed: forgotten password and the link from the email
    if (PUBLIC_EMAIL_ROUTES.includes(head) && m === 'POST') return await handlePublicEmail({ head, request, env, h });
    if (head === 'me') {
      if (sub === 'password' && m === 'POST') { need(me); return await changeOwnPassword(request, env, me); }
      if (sub === 'lang' && m === 'POST') {
        need(me);
        const lang = (await body(request)).lang === 'ar' ? 'ar' : 'en';
        await env.DB.prepare('UPDATE users SET lang = ? WHERE id = ?').bind(lang, me.id).run();
        return json({ ok: true, lang });
      }
      if (!me) {
        const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();
        return json({ user: null, firstRun: !n });
      }
      return json({ user: publicUser(realMe) });
    }
    if (PLANNER_ROUTES.includes(head)) {
      return await handlePlanner({ request, env, head, me, need, isOwner, passwordOk, getSetting, setSetting, audit, fail });
    }
    need(me);
    if (ACCOUNTING_ROUTES.includes(head)) return await handleAccounting({ head, sub, request, env, me, h });
    if (EMAIL_ROUTES.includes(head)) return await handleEmail({ head, request, env, me, h });
    if (INVENTORY_ROUTES.includes(head)) return await handleInventory({ head, sub, request, env, me, h });
    if (LOYALTY_ROUTES.includes(head)) return await handleLoyalty({ head, sub, request, env, me, h });
    if (PURCHASE_ROUTES.includes(head)) return await handlePurchases({ head, sub, request, env, me, h });
    if (TILL_ROUTES.includes(head)) return await handleTillChecks({ head, sub, request, env, me, h });
    if (DRIVE_ROUTES.includes(head)) return await handleDriveInvoices({ head, sub, request, env, me, h });
    if (INTEGRATION_ROUTES.includes(head)) return await handleIntegrationKeys({ head, sub, request, env, me, h });
    if (SHEET_ROUTES.includes(head)) return await handleReconcile({ head, sub, request, env, me, h });
    if (ISSUE_ROUTES.includes(head)) return await handleIssues({ head, sub, request, env, me, h });
    if (TOPAY_ROUTES.includes(head)) return await handleToPay({ head, sub, request, env, me, h });
    if (SUPPLIER_ROUTES.includes(head)) return await handleSuppliers({ head, sub, request, env, me, h });
    if (PRODUCT_COST_ROUTES.includes(head)) return await handleProductCosts({ head, sub, request, env, me, h });
    if (TEAM_ROUTES.includes(head)) {
      const origin = new URL(request.url).origin;
      return await handleTeam({ head, sub, request, env, me, h, notify: (u, subject, text, html) => notify(env, h, origin, u, subject, text, html) });
    }
    switch (head) {
      case 'users': return await users(request, env, me, idOf(sub));
      case 'shifts': return await shifts(request, env, me, idOf(sub));
      case 'clock':
        if (!sub && m === 'GET') { need(me, 'barista'); return await clockStatus(env, me); }
        if ((sub === 'in' || sub === 'out') && m === 'POST') return await clock(request, env, me, sub);
        break;
      case 'attendance': return await attendance(request, env, me, idOf(sub));
      case 'attendance-requests': return await attendanceRequests(request, env, me, sub, h);
      case 'site': return await site(request, env, me);
      case 'upload-token': {
        // the POS computer's key for uploading the sales database (shown once)
        need(me, 'owner');
        if (m === 'GET') {
          const t = await getSetting(env.DB, 'uploadToken');
          const meta = env.DATA ? (await env.DATA.list({ prefix: 'dataset' }).catch(() => null))?.keys.find((k) => k.name === 'dataset')?.metadata : null;
          const auto = await getSetting(env.DB, 'uploaderAutoUpdate');
          const seen = await getSetting(env.DB, 'uploaderSeen');
          const till = await getSetting(env.DB, 'tillUpload');
          const { default: script } = await import('../pos-uploader/MariamCoffeeUploader.ps1').catch(() => ({ default: '' }));
          const latest = (script.match(/\$version = '(\d+)'/) || [])[1] || null;
          return json({ exists: !!t, createdAt: t?.createdAt || null, lastUpload: meta || null, autoUpdate: auto !== false, installed: seen || null, latest, tillUpload: till || null });
        }
        if (m === 'PATCH') {
          const b = await body(request);
          await setSetting(env.DB, 'uploaderAutoUpdate', b.autoUpdate !== false);
          await audit(env.DB, me, 'settings.uploader-auto', b.autoUpdate !== false ? 'on' : 'off');
          return json({ ok: true, autoUpdate: b.autoUpdate !== false });
        }
        if (m === 'POST') {
          const token = 'mcu_' + newToken().slice(0, 40);
          await setSetting(env.DB, 'uploadToken', { hash: await sha256Hex(token), createdAt: nowIso() });
          await audit(env.DB, me, 'settings.upload-token', 'New POS upload key');
          return json({ token });
        }
        if (m === 'DELETE') { await env.DB.prepare("DELETE FROM settings WHERE key = 'uploadToken'").run(); await audit(env.DB, me, 'settings.upload-token', 'POS upload key removed'); return json({ ok: true }); }
        break;
      }
      case 'activity': return await activity(request, env, me);
      case 'my-pay': {
        // a person's own clock-ins and pay for a period they choose (from / to, local dates)
        need(me);
        const url = new URL(request.url);
        // a manager, the accountant or the owner can open anyone's (pay only for finance)
        const other = Number(url.searchParams.get('user')) || null;
        if (other && other !== me.id) need(me, 'manager', 'accountant');
        const who = other ? await env.DB.prepare('SELECT id, name, rate, pay_type, monthly_salary, start_date FROM users WHERE id = ?').bind(other).first() : me;
        if (!who) fail(404, 'Person not found.');
        const showPay = who.id === me.id || has(me, 'accountant');
        const today = localParts().date;
        const from = isDate(url.searchParams.get('from')) ? url.searchParams.get('from') : today.slice(0, 8) + '01';
        const to = isDate(url.searchParams.get('to')) ? url.searchParams.get('to') : today;
        if (to < from) fail(400, 'The end date is before the start.');
        const { results } = await env.DB.prepare('SELECT id, in_at, out_at, edited_by, note FROM attendance WHERE user_id = ? AND in_at >= ? AND in_at < ? ORDER BY in_at')
          .bind(who.id, localToIso(from, '00:00'), localToIso(addDaysIso(to, 1), '00:00')).all();
        const { PAY_HISTORY_SCHEMA } = await import('./accounting.js');
        await env.DB.prepare(PAY_HISTORY_SCHEMA).run();
        const history = showPay ? (await env.DB.prepare('SELECT user_id, month, pay_type, monthly_salary, rate FROM pay_history WHERE user_id = ? ORDER BY month').bind(who.id).all()).results : [];
        return json({ from, to, today, now: nowIso(), records: results, history, person: { id: who.id, name: who.name },
          pay: showPay ? { id: who.id, pay_type: who.pay_type || null, rate: who.rate ?? null, monthly_salary: who.monthly_salary ?? null, start_date: who.start_date || null } : null });
      }
      case 'server-errors': {
        // the last server errors (owner): what went wrong, where (Cloudflare location, country) and when
        need(me, 'owner');
        const list = await env.DATA.list({ prefix: 'error:' });
        const keys = list.keys.map((k) => k.name).sort().reverse().slice(0, 50);
        return json({ errors: (await Promise.all(keys.map((k) => env.DATA.get(k, 'json')))).filter(Boolean) });
      }
      default:
    }
    return json({ error: 'Not found' }, 404);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(e);
    // kept so it can be looked at later (the last 50), with a short reference shown to the person
    const ref = Math.random().toString(36).slice(2, 8);
    try {
      const cf = request.cf || {};
      await env.DATA?.put(`error:${Date.now()}:${ref}`, JSON.stringify({ at: new Date().toISOString(), ref, path, method: request.method,
        message: String(e?.message || e).slice(0, 500), stack: String(e?.stack || '').slice(0, 1500), colo: cf.colo || null, country: cf.country || null }), { expirationTtl: 60 * 86400 });
    } catch { /* never mind */ }
    return json({ error: `Something went wrong on the server. Please try again. (ref ${ref}: ${String(e?.message || e).slice(0, 120)})` }, 500);
  }
}

export const STAFF_ROUTES = [...ISSUE_ROUTES, ...TOPAY_ROUTES, ...SUPPLIER_ROUTES, ...PRODUCT_COST_ROUTES, ...SHEET_ROUTES, ...INTEGRATION_ROUTES, ...DRIVE_ROUTES, ...TILL_ROUTES, ...PURCHASE_ROUTES, ...LOYALTY_ROUTES, ...INVENTORY_ROUTES, ...PLANNER_ROUTES, ...ACCOUNTING_ROUTES, ...EMAIL_ROUTES, ...PUBLIC_EMAIL_ROUTES, ...TEAM_ROUTES, 'login', 'logout', 'me', 'users', 'shifts', 'clock', 'attendance', 'site', 'activity', 'upload-token', 'server-errors', 'my-pay', 'attendance-requests'];
