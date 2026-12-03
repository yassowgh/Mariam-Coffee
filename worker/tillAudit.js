// Till checks: finds orders deleted or changed on the till (ASEAL cash register), and who was logged in.
//
// The POS uploader (v3+) sends the till tables every 30 minutes: PUT /api/till-audit (zip, same upload key as /api/data):
//   CRInvoices / CRDetails      open (not yet paid) orders and their lines
//   CROldInvoices / CROldDetails closed (paid) orders and their lines
//   CRLog                        shifts: who opened and closed the till session
// Each upload is compared with the previous one (a compact copy is kept in KV):
//   closed_deleted   a paid order that was there before is gone (its items are known from the earlier upload)
//   closed_changed   a paid order whose items or total changed after it was paid
//   open_deleted     an open order that is gone without a paid order with the same items appearing
//   open_reduced     items removed from an open order
//   gap              an order number missing from the paid orders that we never saw (deleted between two uploads,
//                    or before monitoring started); the accounts (Invoices.DB) often still hold its receipt and items
// Deleted open orders can also leave their bytes in the file ("slack"): those are recovered and checked the same way.
// The first upload sets the starting point: what it finds is listed as history and is not emailed.

import { unzipSync } from 'fflate';
import { readTable } from '../src/lib/paradox.js';
import { sendMany } from './email.js';

export const TILL_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS till_events (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE, kind TEXT NOT NULL,
    detected_at TEXT NOT NULL, baseline INTEGER NOT NULL DEFAULT 0, order_uno INTEGER, receipt_no INTEGER, order_at TEXT,
    amount REAL, payment TEXT, items TEXT, before_items TEXT, before_amount REAL, rung_by INTEGER, dealer TEXT,
    window_from TEXT, window_to TEXT, shift_users TEXT, detail TEXT, emailed INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS till_events_at ON till_events(detected_at)`,
];
export const TILL_ROUTES = ['till-checks'];
const SNAP_KEY = 'till-snapshot';
const TZ_MIN = 180; // Istanbul

const WANT = {
  crinvoices: ['UNo', 'NetTotal', 'CashPayment', 'CreditCardPayment', 'Dealer', 'User', 'ItemsCount'],
  crdetails: ['UNo', 'Counter', 'Quantity', 'Name', 'QuantityPrice'],
  croldinvoices: ['UNo', 'Type', 'No', 'Date', 'Time', 'NetTotal', 'CashPayment', 'CreditCardPayment', 'Dealer', 'User'],
  crolddetails: ['UNo', 'Quantity', 'Name'],
  crlog: ['UNo', 'StartDate', 'StartTime', 'EndDate', 'EndTime', 'User', 'ClosedByUser', 'CashSales', 'CreditCardSales', 'CashSalesReturn', 'SalesReturn'],
};

const pad = (n) => String(n).padStart(2, '0');
const hm = (ms) => (ms == null ? '' : `${pad(Math.floor(ms / 3600000) % 24)}:${pad(Math.floor(ms / 60000) % 60)}`);
const at = (date, ms) => (date ? `${String(date).slice(0, 10)} ${hm(ms) || '00:00'}` : null);
const localNow = (iso = new Date().toISOString()) => { const d = new Date(Date.parse(iso) + TZ_MIN * 60e3).toISOString(); return `${d.slice(0, 10)} ${d.slice(11, 16)}`; };
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const payOf = (r) => { const c = Number(r.CashPayment) || 0, k = Number(r.CreditCardPayment) || 0; return c && k ? 'cash + card' : k ? 'card' : c ? 'cash' : 'unpaid'; };
const itemsKey = (s) => String(s || '').split('; ').filter(Boolean).sort().join('; ');

function linesByUno(rows) {
  const m = new Map();
  const seen = new Set(); // a deleted record can be left in the file more than once
  for (const d of rows) {
    if (!(Number(d.Quantity) > 0) || !d.Name) continue;
    if (d.Counter != null) { const k = `${d.UNo}:${d.Counter}`; if (seen.has(k)) continue; seen.add(k); }
    if (!m.has(d.UNo)) m.set(d.UNo, []);
    m.get(d.UNo).push(`${Number(d.Quantity)}x ${String(d.Name).trim()}`);
  }
  return new Map([...m].map(([k, v]) => [k, v.join('; ')]));
}

async function tablesOf(zipBytes) {
  const files = unzipSync(new Uint8Array(zipBytes), { filter: (f) => /\.db$/i.test(f.name) });
  const t = {};
  for (const [path, buf] of Object.entries(files)) {
    const name = path.split('/').pop().replace(/\.db$/i, '').toLowerCase();
    if (!WANT[name]) continue;
    const slack = name === 'crinvoices' || name === 'crdetails';
    t[name] = (await readTable(buf, { fields: WANT[name], yieldEvery: 1e9, slack })).rows;
  }
  return t;
}

/** The till's state from one upload, in a compact form. */
function snapshotOf(t, uploadedAt) {
  const oldLines = linesByUno(t.crolddetails || []);
  const closed = {};
  let maxUno = 0;
  for (const r of t.croldinvoices || []) {
    if (!(r.UNo > 0)) continue;
    closed[r.UNo] = [r.No ?? null, at(r.Date, r.Time), r2(r.NetTotal), payOf(r), r.User ?? null, r.Dealer || '', oldLines.get(r.UNo) || '', r.Type ?? null];
    if (r.UNo > maxUno) maxUno = r.UNo;
  }
  const live = (t.crinvoices || []).filter((r) => !r._slack && r.UNo > 0);
  const liveDetails = linesByUno((t.crdetails || []).filter((d) => !d._slack));
  const open = {};
  for (const r of live) open[r.UNo] = [r2(r.NetTotal), payOf(r), r.User ?? null, r.Dealer || '', liveDetails.get(r.UNo) || ''];
  // deleted open orders left in the file
  const slackDetails = linesByUno((t.crdetails || []).filter((d) => d._slack && !open[d.UNo]));
  const slack = {};
  for (const r of (t.crinvoices || []).filter((x) => x._slack && x.UNo > 0 && x.UNo < 1e7 && !open[x.UNo])) {
    slack[`${r.UNo}:${r2(r.NetTotal)}`] = [r.UNo, r2(r.NetTotal), payOf(r), r.User ?? null, r.Dealer || '', slackDetails.get(r.UNo) || ''];
  }
  const shifts = (t.crlog || []).filter((s) => s.UNo > 0).map((s) => ({
    uno: s.UNo, start: at(s.StartDate, s.StartTime), end: s.EndDate ? at(s.EndDate, s.EndTime) : null, user: s.User ?? null, closedBy: s.ClosedByUser ?? null,
    cash: r2(s.CashSales), card: r2(s.CreditCardSales), returns: r2((Number(s.CashSalesReturn) || 0) + (Number(s.SalesReturn) || 0)),
  })).sort((a, b) => a.uno - b.uno);
  return { at: uploadedAt, closed, maxUno, open, slack, shifts: shifts.slice(-400), hasLog: !!t.crlog };
}

/** Who was logged in on the till at a time, or during a window. */
function shiftUsers(shifts, from, to = from) {
  if (!from) return [];
  const hit = shifts.filter((s) => s.start && s.start <= to && (!s.end || s.end >= from));
  return [...new Set(hit.flatMap((s) => [s.user, s.closedBy]).filter((u) => u != null))];
}

/** Receipts in the accounts (Invoices.DB of the last sales upload), by receipt number, for orders gone from the till. */
async function accountsByNo(env, nos) {
  if (!nos.length) return new Map();
  const zip = await env.DATA.get('dataset', { type: 'arrayBuffer' });
  if (!zip) return new Map();
  const files = unzipSync(new Uint8Array(zip), { filter: (f) => /(^|\/)(invoices|stocktransdetails)\.db$/i.test(f.name) });
  const get = (n) => Object.entries(files).find(([p]) => p.split('/').pop().toLowerCase() === n)?.[1];
  const inv = get('invoices.db'), std = get('stocktransdetails.db');
  if (!inv) return new Map();
  const want = new Set(nos);
  const rows = (await readTable(inv, { fields: ['IUNo', 'Type', 'No', 'Date', 'Time', 'NetTotal', 'CashPayment', 'ChequePayment'], yieldEvery: 1e9 })).rows.filter((r) => want.has(r.No) && r.Type === 10);
  const ius = new Set(rows.map((r) => r.IUNo));
  const lines = new Map();
  if (std && ius.size) {
    for (const d of (await readTable(std, { fields: ['IUNo', 'Name', 'Quantity'], yieldEvery: 1e9 })).rows) {
      if (!ius.has(d.IUNo) || !(Number(d.Quantity) > 0)) continue;
      if (!lines.has(d.IUNo)) lines.set(d.IUNo, []);
      lines.get(d.IUNo).push(`${Number(d.Quantity)}x ${String(d.Name || '').trim()}`);
    }
  }
  return new Map(rows.map((r) => [r.No, { at: at(r.Date, r.Time), amount: r2(r.NetTotal), payment: (Number(r.ChequePayment) || 0) && (Number(r.CashPayment) || 0) ? 'cash + card' : (Number(r.ChequePayment) || 0) ? 'card' : 'cash', items: (lines.get(r.IUNo) || []).join('; ') }]));
}

/** Compare this upload with the last one and record what was deleted or changed. */
export async function runTillAudit(env, zipBytes, uploadedAt = new Date().toISOString()) {
  const db = env.DB;
  await db.batch(TILL_SCHEMA.map((q) => db.prepare(q)));
  const t = await tablesOf(zipBytes);
  if (!t.croldinvoices) return { skipped: 'no CROldInvoices in the upload' };
  const now = snapshotOf(t, uploadedAt);
  const prevRaw = await env.DATA.get(SNAP_KEY);
  const prev = prevRaw ? JSON.parse(prevRaw) : null;
  const baseline = prev ? 0 : 1;
  const winFrom = prev ? localNow(prev.at) : null, winTo = localNow(uploadedAt);
  const shifts = now.shifts.length ? now.shifts : prev?.shifts || [];
  const events = [];
  const add = (e) => events.push({ baseline, window_from: e.order_at ? null : winFrom, window_to: e.order_at ? null : winTo, ...e,
    shift_users: JSON.stringify(e.order_at ? shiftUsers(shifts, e.order_at) : shiftUsers(shifts, winFrom || winTo, winTo)) });

  // ---- paid orders that are gone or changed
  const unos = Object.keys(now.closed).map(Number).sort((a, b) => a - b);
  if (prev) {
    for (const [k, p] of Object.entries(prev.closed)) {
      const u = Number(k), c = now.closed[k];
      if (!c) { add({ key: `closed:${u}`, kind: 'closed_deleted', order_uno: u, receipt_no: p[0], order_at: p[1], amount: p[2], payment: p[3], rung_by: p[4], dealer: p[5], items: p[6] }); continue; }
      if (Math.abs(c[2] - p[2]) > 0.009 || itemsKey(c[6]) !== itemsKey(p[6])) {
        add({ key: `changed:${u}:${c[2]}:${itemsKey(c[6]).length}`, kind: 'closed_changed', order_uno: u, receipt_no: c[0], order_at: c[1], amount: c[2], payment: c[3], rung_by: c[4], dealer: c[5], items: c[6], before_items: p[6], before_amount: p[2] });
      }
    }
  }
  // ---- order numbers missing that we never saw (deleted before we could see them)
  const gapNos = [];
  const gaps = [];
  const closedNos = new Set(Object.values(now.closed).map((c) => c[0]));
  for (let i = 1; i < unos.length; i++) {
    const a = now.closed[unos[i - 1]], b = now.closed[unos[i]];
    if (unos[i] - unos[i - 1] <= 1) continue;
    const missing = [];
    for (let u = unos[i - 1] + 1; u < unos[i]; u++) if (!prev?.closed[u]) missing.push(u);
    if (!missing.length) continue;
    const nos = [];
    if (Number.isFinite(a[0]) && Number.isFinite(b[0])) for (let n = a[0] + 1; n < b[0] && nos.length < 20; n++) if (!closedNos.has(n)) nos.push(n);
    gaps.push({ missing, nos, from: a[1], to: b[1] });
    gapNos.push(...nos);
  }
  const acc = await accountsByNo(env, gapNos).catch(() => new Map());
  for (const g of gaps) {
    g.missing.forEach((u, i) => {
      const no = g.nos.length === g.missing.length ? g.nos[i] : null;
      const a = no != null ? acc.get(no) : null;
      // the accounts date is the business day: an order after midnight shows the day before
      const when = a?.at ? (g.to && a.at.slice(11) <= g.to.slice(11) ? `${g.to.slice(0, 10)} ${a.at.slice(11)}` : `${(g.from || a.at).slice(0, 10)} ${a.at.slice(11)}`) : null;
      add({ key: `gap:${u}`, kind: 'gap', order_uno: u, receipt_no: no, order_at: when, amount: a?.amount ?? null, payment: a?.payment || null, items: a?.items || null,
        window_from: g.from, window_to: g.to, detail: a ? 'Paid and in the accounts, then removed from the till history.' : 'No record left: the order was deleted.' });
    });
  }
  // fix the window and the logged-in users for gaps (between the orders before and after)
  for (const e of events) if (e.kind === 'gap') e.shift_users = JSON.stringify(e.order_at ? shiftUsers(shifts, e.order_at) : shiftUsers(shifts, e.window_from, e.window_to));

  // ---- open orders that are gone: paid (a paid order with the same items appeared) or deleted
  const recent = prev ? unos.filter((u) => u > prev.maxUno - 20) : unos.slice(-400);
  const paidItems = new Map();
  for (const u of recent) { const k = itemsKey(now.closed[u][6]); paidItems.set(k, (paidItems.get(k) || 0) + 1); }
  const takePaid = (items, amount) => {
    const k = itemsKey(items);
    if (k && paidItems.get(k) > 0) { paidItems.set(k, paidItems.get(k) - 1); return true; }
    if (!k) return recent.some((u) => Math.abs(now.closed[u][2] - amount) < 0.01);
    return false;
  };
  const gone = [];
  if (prev) {
    for (const [k, p] of Object.entries(prev.open)) {
      const c = now.open[k];
      if (!c) { gone.push({ uno: Number(k), amount: p[0], payment: p[1], user: p[2], dealer: p[3], items: p[4] }); continue; }
      // items taken off an open order
      const before = itemsKey(p[4]).split('; ').filter(Boolean), after = itemsKey(c[4]).split('; ').filter(Boolean);
      const removed = before.filter((x) => { const i = after.indexOf(x); if (i >= 0) { after.splice(i, 1); return false; } return true; });
      if (removed.length && c[0] < p[0] - 0.009) add({ key: `reduced:${k}:${c[0]}`, kind: 'open_reduced', order_uno: Number(k), amount: c[0], before_amount: p[0], items: c[4], before_items: p[4], payment: c[1], rung_by: c[2], dealer: c[3], detail: `Removed: ${removed.join('; ')}` });
    }
  }
  for (const [k, s] of Object.entries(now.slack)) {
    if (prev?.slack[k] || (prev && prev.open[s[0]])) continue; // seen before, or handled above
    gone.push({ uno: s[0], amount: s[1], payment: s[2], user: s[3], dealer: s[4], items: s[5], slack: true });
  }
  for (const g of gone) {
    if (takePaid(g.items, g.amount)) continue;
    add({ key: `open:${g.uno}:${g.amount}`, kind: 'open_deleted', order_uno: g.uno, amount: g.amount, payment: g.payment, rung_by: g.user, dealer: g.dealer, items: g.items,
      detail: g.slack ? 'Found left over in the open-orders file; no paid order with the same items followed it.' : 'Was open, then removed without being paid.' });
  }

  // ---- save
  const stmts = events.map((e) => db.prepare(`INSERT INTO till_events (key, kind, detected_at, baseline, order_uno, receipt_no, order_at, amount, payment, items, before_items, before_amount, rung_by, dealer, window_from, window_to, shift_users, detail)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(key) DO NOTHING`)
    .bind(e.key, e.kind, uploadedAt, e.baseline, e.order_uno ?? null, e.receipt_no ?? null, e.order_at ?? null, e.amount ?? null, e.payment ?? null, e.items || null, e.before_items || null, e.before_amount ?? null, e.rung_by ?? null, e.dealer || null, e.window_from ?? null, e.window_to ?? null, e.shift_users, e.detail || null));
  for (let i = 0; i < stmts.length; i += 90) await db.batch(stmts.slice(i, i + 90));
  await env.DATA.put(SNAP_KEY, JSON.stringify(now));
  const current = [...now.shifts].reverse().find((s) => !s.end) || null;
  const openTotal = r2(Object.values(now.open).reduce((t, o) => t + o[0], 0));
  await db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind('tillAudit', JSON.stringify({
    at: uploadedAt, lastOrder: unos.length ? now.closed[unos[unos.length - 1]][1] : null, orders: unos.length, open: Object.keys(now.open).length, openTotal,
    session: current, lastShifts: now.shifts.slice(-15).reverse(), hasLog: now.hasLog, first: prev ? undefined : true,
  })).run();

  // ---- email what is new (not the starting point)
  const fresh = baseline ? [] : (await db.prepare('SELECT * FROM till_events WHERE emailed = 0 AND baseline = 0 ORDER BY id').all()).results;
  let mail = null;
  if (fresh.length) {
    const names = (await getNames(db)) || {};
    const { results } = await db.prepare("SELECT email FROM users WHERE active = 1 AND email IS NOT NULL AND email <> '' AND ((',' || roles || ',') LIKE '%,owner,%' OR (',' || roles || ',') LIKE '%,manager,%' OR (',' || roles || ',') LIKE '%,accountant,%')").all();
    const to = [...new Set(results.map((x) => x.email.toLowerCase()))];
    const text = `The till shows ${fresh.length} deleted or changed order${fresh.length === 1 ? '' : 's'}:\n\n` + fresh.map((e) => describe(e, names)).join('\n\n')
      + `\n\nLogged in on the till now: ${current ? userName(names, current.user) + ' (since ' + current.start + ')' : 'no open session'}.\n\nSee all of them in Till checks:\nhttps://mariamcoffeeshop.com/management/staff`;
    mail = to.length ? await sendMany(env, { getSetting: async (d, key) => { const r = await d.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first(); return r ? JSON.parse(r.value) : null; } }, to, `Mariam Coffee: ${fresh.length} order${fresh.length === 1 ? '' : 's'} deleted or changed on the till`, text) : { sent: 0, failed: ['no email addresses'] };
    if (mail.sent) await db.batch(fresh.map((e) => db.prepare('UPDATE till_events SET emailed = 1 WHERE id = ?').bind(e.id)));
  }
  return { events: events.length, baseline: !!baseline, emailed: fresh.length, mail };
}

const KIND = {
  closed_deleted: 'Paid order deleted', closed_changed: 'Paid order changed', open_deleted: 'Open order deleted',
  open_reduced: 'Items removed from an open order', gap: 'Order number missing',
};
const tl = (n) => (n == null ? '' : `${Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 })} TL`);
async function getNames(db) { const r = await db.prepare("SELECT value FROM settings WHERE key = 'tillUsers'").first(); return r ? JSON.parse(r.value) : {}; }
const userName = (names, u) => (u == null ? 'unknown' : names[u] ? `${names[u]} (till user ${u})` : `till user ${u}`);
function describe(e, names) {
  const users = JSON.parse(e.shift_users || '[]');
  return [
    `• ${KIND[e.kind]}${e.receipt_no ? ` · receipt #${e.receipt_no}` : ''}${e.order_uno ? ` · order ${e.order_uno}` : ''}${e.dealer ? ` · “${e.dealer}”` : ''}`,
    e.order_at ? `  Time: ${e.order_at}` : e.window_from ? `  Between ${e.window_from} and ${e.window_to}` : '',
    e.amount != null ? `  Amount: ${tl(e.amount)}${e.payment ? ` (${e.payment})` : ''}${e.before_amount != null ? `, was ${tl(e.before_amount)}` : ''}` : '',
    e.items ? `  Items: ${e.items}` : '',
    e.before_items ? `  Before: ${e.before_items}` : '',
    e.detail ? `  ${e.detail}` : '',
    e.rung_by != null ? `  Rung up by: ${userName(names, e.rung_by)}` : '',
    `  Logged in on the till: ${users.length ? users.map((u) => userName(names, u)).join(', ') : 'not known'}`,
  ].filter(Boolean).join('\n');
}

// ---- PUT /api/till-audit (from the POS uploader; the caller checks the upload key)
export async function handleTillUpload(request, env, ctx) {
  const body = await request.arrayBuffer();
  if (!body.byteLength) return Response.json({ error: 'Empty upload.' }, { status: 400 });
  if (body.byteLength > 24 * 1048576) return Response.json({ error: 'The till tables are larger than 24 MB.' }, { status: 413 });
  let meta = {};
  try { meta = JSON.parse(decodeURIComponent(request.headers.get('x-meta') || '%7B%7D')); } catch { /* ignore */ }
  const uploadedAt = new Date().toISOString();
  // keep the last upload (to look at again if needed)
  const info = { uploadedAt, bytes: body.byteLength, name: String(meta.name || '').slice(0, 120), folder: String(meta.folder || '').slice(0, 200), files: String(meta.files || '').slice(0, 600), version: String(meta.version || '').slice(0, 20) };
  await env.DATA.put('till-audit', body, { metadata: info });
  await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind('tillUpload', JSON.stringify(info)).run();
  // checked before answering (a check left running after the answer can be cut off without any trace);
  // if it fails, the uploader logs the error and sends the tables again on its next run
  try {
    const r = await runTillAudit(env, body, uploadedAt);
    console.log('till audit', JSON.stringify(r));
    return Response.json({ ok: true, uploadedAt, checked: r });
  } catch (e) {
    console.error('till audit', e);
    return Response.json({ error: `The till tables were received but could not be checked: ${e.message}` }, { status: 500 });
  }
}

// ---- GET /api/till-checks (managers, finance, owner) · PUT /api/till-checks/users { names: { "2": "Jawad" } }
export async function handleTillChecks({ sub, request, env, me, h }) {
  const db = env.DB;
  h.need(me, 'manager', 'accountant');
  if (sub === 'users' && request.method === 'PUT') {
    const b = await h.body(request);
    const names = {};
    for (const [k, v] of Object.entries(b.names || {})) { const s = h.str(v, 60); if (/^\d{1,4}$/.test(k) && s) names[k] = s; }
    await h.setSetting(db, 'tillUsers', names);
    await h.audit(db, me, 'till.users', names);
    return h.json({ ok: true, names });
  }
  if (request.method !== 'GET') h.fail(405, 'Not allowed.');
  const status = await h.getSetting(db, 'tillAudit');
  const names = (await h.getSetting(db, 'tillUsers')) || {};
  const events = (await db.prepare('SELECT * FROM till_events ORDER BY baseline ASC, coalesce(order_at, window_to, detected_at) DESC, id DESC LIMIT 1500').all()).results;
  const meta = await h.getSetting(db, 'tillUpload');
  const seen = new Set([...events.flatMap((e) => [e.rung_by, ...JSON.parse(e.shift_users || '[]')]), ...(status?.lastShifts || []).flatMap((s) => [s.user, s.closedBy])].filter((u) => u != null).map(String));
  return h.json({ status, upload: meta, names, users: [...seen].sort((a, b) => a - b), events: events.map((e) => ({ ...e, shift_users: JSON.parse(e.shift_users || '[]') })) });
}
