// Money → Suppliers. The site is the master list: accountant, manager and owner create and edit suppliers here.
// "Import from the sheet" (also the "Sync now" button) reads the spreadsheet once more: the master tab "قائمة الموردين"
// gives the suppliers (code, category, contact, company that pays, statement link, balance still owed at import), and
// each supplier's own tab ("مشتريات - …", "MARO ISTANBUL", …) gives the items bought with their prices. A new import
// adds only what is not here yet and never overwrites what was edited on the site. "Undo the import" removes what came
// from the sheet (source 'sheet'); suppliers created on the site stay.
// A supplier's purchases, payments and balance come from the site's own costs: a cost belongs to a supplier when it is
// linked to it, or when its payee / name / invoice supplier contains one of the supplier's match words.
import { DEFAULT_SHEET, fold, money, parseCsv } from './expenseSheet.js';

export const SUPPLIER_ROUTES = ['suppliers'];
export const SUPPLIER_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS suppliers (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT, name TEXT NOT NULL, category TEXT, phone TEXT,
    pay_from TEXT, statement_link TEXT, terms TEXT, opening_balance REAL, opening_note TEXT, match TEXT, notes TEXT,
    active INTEGER NOT NULL DEFAULT 1, source TEXT NOT NULL DEFAULT 'site', edited INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL, created_by INTEGER, updated_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS supplier_items (id INTEGER PRIMARY KEY AUTOINCREMENT, supplier_id INTEGER NOT NULL, date TEXT, item TEXT NOT NULL,
    unit TEXT, qty REAL, price REAL, total REAL, invoice_no TEXT, source TEXT NOT NULL DEFAULT 'site', sheet_tab TEXT, created_at TEXT NOT NULL)`,
  'CREATE INDEX IF NOT EXISTS supplier_items_s ON supplier_items (supplier_id, date)',
];
const SKIP_TABS = /سجل المصروفات|المطلوب دفعها|قائمة الموردين/;
const GENERIC = new Set(['ltd', 'sti', 'şti', 'limited', 'sirketi', 'şirketi', 'ticaret', 'tic', 'gida', 'gıda', 've', 'dis', 'dış', 'group', 'grup', 'coffee', 'bakery', 'kahve', 'urunleri', 'ürünleri', 'temizlik', 'dag', 'dağ', 'istanbul', 'sweets', 'san', 'as', 'a.s.']);
const dateOf = (v) => { const t = String(v || '').trim(); let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return m[0]; m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/); return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null; };
const num = (v) => { const n = money(v); return n == null ? null : n; };
/** Default match words from a name: its first distinctive word ("CREPELLO", "BMD", "RUELLE"…). */
export const defaultMatch = (name) => fold(name).split(/[^a-z0-9؀-ۿçğışöü]+/).filter((w) => w.length >= 3 && !GENERIC.has(w)).slice(0, 1).join(', ');
const words = (s) => String(s || '').split(',').map((w) => fold(w)).filter((w) => w.length >= 3);

/** The spreadsheet's tabs (name + gid) from its public page. */
async function sheetTabs(id) {
  const res = await fetch(`https://docs.google.com/spreadsheets/d/${encodeURIComponent(id)}/htmlview`, { headers: { 'user-agent': 'Mozilla/5.0 (MariamCoffee suppliers)' } });
  const html = await res.text();
  const tabs = [];
  for (const m of html.matchAll(/name: "((?:[^"\\]|\\.)*)"[^}]*?gid: "(\d+)"/g)) {
    let name = m[1];
    try { name = JSON.parse(`"${name}"`); } catch { /* keep as is */ }
    tabs.push({ name: name.replace(/\s+/g, ' ').trim(), gid: m[2] });
  }
  if (!tabs.length) throw new Error('The spreadsheet tabs could not be read: share it “anyone with the link can view”.');
  return tabs;
}
async function tabCsv(id, gid) {
  const res = await fetch(`https://docs.google.com/spreadsheets/d/${encodeURIComponent(id)}/gviz/tq?tqx=out:csv&gid=${gid}`, { headers: { 'user-agent': 'Mozilla/5.0 (MariamCoffee suppliers)' } });
  const text = await res.text();
  if (!res.ok || /^\s*<!doctype html|<html/i.test(text)) throw new Error('A tab could not be read.');
  return parseCsv(text).map((r) => r.map((x) => String(x || '').replace(/\s+/g, ' ').trim()));
}

/** The master tab: one supplier per row with a code like APP-01. */
function masterRows(csv) {
  return csv.filter((r) => /^[A-Z]{2,4}-\d+$/.test(r[0] || '')).map((r) => ({
    code: r[0], category: r[1] || null, name: r[2] || r[1] || r[0], phone: r[3] || null, opening_balance: num(r[5]),
    pay_from: r[6] || null, statement_link: /^https?:\/\//.test(r[7] || '') ? r[7] : null,
    opening_note: [r[8] && `Payment: ${r[8]}`, r[9] && `Next payment: ${r[9]}`, r[10] && `Invoices vs delivery: ${r[10]}`, r[4] && `Bought (sheet): ${r[4]}`].filter(Boolean).join(' · ') || null,
    notes: r[11] || null,
  }));
}

/** A supplier's tab: the item lines (item, unit, quantity, unit price, total), with the date carried down from the line above. */
function itemRows(csv) {
  const out = [];
  let date = null;
  for (const r of csv) {
    const d = dateOf(r[1]);
    if (d) date = d;
    const ledger = /^(ORD|PAY)-\d+/.test(r[0]) && !/^\d+$/.test(r[2] || '');
    const isLine = (/^\d+$/.test(r[0]) || (/^ORD-\d+/.test(r[0]) && /^\d+$/.test(r[2] || ''))) && !ledger;
    const item = r[3];
    const total = num(r[7]), price = num(r[6]), qty = num(r[5]);
    if (!isLine || !item || /اسم الصنف|item/i.test(item) || !(total > 0 || price > 0)) continue;
    out.push({ date: d || date, item: item.slice(0, 200), unit: r[4] || null, qty, price: price ?? (qty ? Math.round((total / qty) * 100) / 100 : null), total: total ?? (qty && price ? qty * price : null), invoice_no: /^[A-Z]{2,}[\w-]*\d/i.test(r[2] || '') ? r[2] : null });
  }
  return out;
}

/** Import (or sync again) from the spreadsheet. Only adds what is missing; never changes what was edited here. */
export async function importSuppliers(env, h, me) {
  const db = env.DB;
  await db.batch(SUPPLIER_SCHEMA.map((q) => db.prepare(q)));
  const cfg = { ...DEFAULT_SHEET, ...((await h.getSetting(db, 'expenseSheet')) || {}) };
  const tabs = await sheetTabs(cfg.id);
  const now = h.nowIso();
  const res = { suppliers: 0, updated: 0, items: 0, tabs: [] };
  const master = tabs.find((t) => /قائمة الموردين/.test(t.name));
  const all = () => db.prepare('SELECT * FROM suppliers').all().then((r) => r.results);
  let list = await all();
  if (master) {
    for (const s of masterRows(await tabCsv(cfg.id, master.gid))) {
      const cur = list.find((x) => (x.code && x.code === s.code) || fold(x.name) === fold(s.name));
      if (!cur) {
        await db.prepare(`INSERT INTO suppliers (code, name, category, phone, pay_from, statement_link, opening_balance, opening_note, match, notes, source, created_at, created_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sheet', ?, ?)`).bind(s.code, s.name, s.category, s.phone, s.pay_from, s.statement_link, s.opening_balance, s.opening_note, defaultMatch(s.name), s.notes, now, me?.id || null).run();
        res.suppliers++;
      } else if (cur.source === 'sheet' && !cur.edited) {
        await db.prepare('UPDATE suppliers SET category = ?, phone = ?, pay_from = ?, statement_link = ?, opening_balance = ?, opening_note = ?, notes = ?, updated_at = ? WHERE id = ?')
          .bind(s.category, s.phone, s.pay_from, s.statement_link, s.opening_balance, s.opening_note, s.notes, now, cur.id).run();
        res.updated++;
      }
    }
    list = await all();
  }
  // each supplier's own tab → its items; the tab belongs to the supplier whose code (APP-04) or name word is in its title
  const have = new Set((await db.prepare('SELECT supplier_id, date, item, total FROM supplier_items').all()).results.map((x) => `${x.supplier_id}|${x.date}|${fold(x.item)}|${x.total}`));
  const cache = new Map();
  const csvOf = async (gid) => { if (!cache.has(gid)) cache.set(gid, await tabCsv(cfg.id, gid)); return cache.get(gid); };
  const supplierOf = (t, csv) => {
    const title = fold([t.name, ...(csv[0] || [])].join(' '));
    const codes = [...title.matchAll(/app-\d+/g)].map((m) => m[0].toUpperCase());
    // the tab's name first (a tab copied from another one keeps the other's code inside)
    return list.find((x) => x.category && fold(x.category) === fold(t.name))
      || list.find((x) => words(x.match || defaultMatch(x.name)).some((w) => fold(t.name).includes(w)))
      || list.find((x) => x.code && codes.includes(x.code.toUpperCase()))
      || list.find((x) => words(x.match || defaultMatch(x.name)).some((w) => title.includes(w)));
  };
  for (const t of tabs.filter((x) => !SKIP_TABS.test(x.name))) {
    const csv = await csvOf(t.gid);
    const s = supplierOf(t, csv);
    if (!s) { res.tabs.push({ tab: t.name, supplier: null }); continue; }
    let n = 0;
    for (const it of itemRows(csv)) {
      const key = `${s.id}|${it.date}|${fold(it.item)}|${it.total}`;
      if (have.has(key)) continue;
      have.add(key);
      await db.prepare(`INSERT INTO supplier_items (supplier_id, date, item, unit, qty, price, total, invoice_no, source, sheet_tab, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'sheet', ?, ?)`)
        .bind(s.id, it.date, it.item, it.unit, it.qty, it.price, it.total, it.invoice_no, t.name, now).run();
      n++;
    }
    res.items += n;
    res.tabs.push({ tab: t.name, supplier: s.name, items: n });
  }
  // the payments written in the supplier tabs → paid costs in Accounting (see supplierPayments.js)
  const { syncSupplierPayments } = await import('./supplierPayments.js');
  res.payments = await syncSupplierPayments(env, h, me, { tabs: tabs.filter((x) => !SKIP_TABS.test(x.name)), tabCsv: csvOf, supplierOf });
  await h.setSetting(db, 'suppliersImport', { at: now, ok: true, ...res, payments: undefined });
  if (me) await h.audit(db, me, 'suppliers.import', { suppliers: res.suppliers, items: res.items });
  return res;
}

/** The costs of each supplier (linked, or by match words), with what is bought, paid and still owed. */
async function ledger(db, list) {
  const costs = (await db.prepare(`SELECT e.id, e.name, e.amount, e.fees, e.date, e.due_date, e.paid_date, e.status, e.payee, e.reason, e.supplier_id,
      (SELECT i.supplier FROM invoices i WHERE i.expense_id = e.id LIMIT 1) AS inv_supplier, c.name AS category, a.name AS account
    FROM expenses e LEFT JOIN categories c ON c.id = e.category_id LEFT JOIN money_accounts a ON a.id = e.account_id
    WHERE e.deleted = 0 AND e.date >= date('now', '-18 months') ORDER BY e.date DESC`).all().catch(() => ({ results: [] }))).results;
  const byId = new Map(list.map((s) => [s.id, { ...s, costs: [] }]));
  const matchers = list.filter((s) => s.active).map((s) => ({ id: s.id, w: words(s.match || defaultMatch(s.name)) })).filter((x) => x.w.length);
  for (const e of costs) {
    let sid = e.supplier_id && byId.has(e.supplier_id) ? e.supplier_id : null;
    if (!sid) {
      const text = fold([e.payee, e.name, e.inv_supplier].join(' '));
      const hits = matchers.filter((m) => m.w.some((w) => text.includes(w)));
      if (hits.length === 1) sid = hits[0].id;
    }
    if (sid) byId.get(sid).costs.push({ ...e, linked: !!e.supplier_id });
  }
  return [...byId.values()].map((s) => {
    const bought = s.costs.reduce((t, e) => t + e.amount, 0);
    const owed = s.costs.filter((e) => e.status !== 'paid').reduce((t, e) => t + e.amount, 0);
    return { ...s, bought, paid: bought - owed, owed, last: s.costs[0]?.date || null, count: s.costs.length };
  });
}

//   GET    /api/suppliers                 list with totals (and import status)
//   GET    /api/suppliers/<id>            one supplier: costs, items and prices
//   POST   /api/suppliers                 create { name, code?, category?, phone?, pay_from?, statement_link?, terms?, match?, notes? }
//   PATCH  /api/suppliers/<id>            edit (same fields, active)
//   POST   /api/suppliers/import          import / sync from the spreadsheet
//   POST   /api/suppliers/undo-import     remove what came from the spreadsheet (owner)
//   POST   /api/suppliers/<id>/items      { date, item, unit, qty, price } add a price line
//   POST   /api/suppliers/<id>/link       { expense_id, unlink? } link a cost to this supplier
export async function handleSuppliers({ sub, request, env, me, h }) {
  const db = env.DB;
  h.need(me, 'manager', 'accountant');
  await db.batch(SUPPLIER_SCHEMA.map((q) => db.prepare(q)));
  await db.prepare('ALTER TABLE expenses ADD COLUMN supplier_id INTEGER').run().catch(() => {});
  const m = request.method;
  const parts = new URL(request.url).pathname.replace(/^\/management/, '').split('/').filter(Boolean);
  const id = sub && /^\d+$/.test(sub) ? Number(sub) : null;
  const action = parts[3];
  const now = h.nowIso();
  const fields = (b) => ({
    name: h.str(b.name, 160), code: h.str(b.code, 20) || null, category: h.str(b.category, 120) || null, phone: h.str(b.phone, 60) || null,
    pay_from: h.str(b.pay_from, 120) || null, statement_link: /^https?:\/\//.test(String(b.statement_link || '')) ? h.str(b.statement_link, 500) : null,
    terms: h.str(b.terms, 200) || null, match: h.str(b.match, 300) || null, notes: h.str(b.notes, 1000) || null,
  });

  if (sub === 'import' && m === 'POST') {
    try { return h.json({ ok: true, ...(await importSuppliers(env, h, me)) }); } catch (e) { await h.setSetting(db, 'suppliersImport', { at: now, ok: false, error: e.message }); h.fail(502, e.message); }
  }
  if (sub === 'undo-import' && m === 'POST') {
    h.need(me, 'owner');
    const ids = (await db.prepare("SELECT id FROM suppliers WHERE source = 'sheet'").all()).results.map((r) => r.id);
    const items = await db.prepare("DELETE FROM supplier_items WHERE source = 'sheet'").run();
    if (ids.length) {
      await db.prepare(`UPDATE expenses SET supplier_id = NULL WHERE supplier_id IN (${ids.map(() => '?').join(',')})`).bind(...ids).run();
      await db.prepare(`DELETE FROM supplier_items WHERE supplier_id IN (${ids.map(() => '?').join(',')})`).bind(...ids).run();
    }
    const { undoSupplierPayments } = await import('./supplierPayments.js');
    const pays = await undoSupplierPayments(db, now);
    await db.prepare("DELETE FROM suppliers WHERE source = 'sheet'").run();
    await h.setSetting(db, 'suppliersImport', null);
    await h.audit(db, me, 'suppliers.undo', { suppliers: ids.length, items: items.meta.changes, payments: pays });
    return h.json({ ok: true, suppliers: ids.length, items: items.meta.changes, payments: pays });
  }
  if (!sub && m === 'POST') {
    const v = fields(await h.body(request));
    if (!v.name) h.fail(400, 'Type the supplier name.');
    if (await db.prepare('SELECT id FROM suppliers WHERE lower(name) = lower(?)').bind(v.name).first()) h.fail(409, 'A supplier with this name already exists.');
    const r = await db.prepare(`INSERT INTO suppliers (code, name, category, phone, pay_from, statement_link, terms, match, notes, source, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'site', ?, ?)`)
      .bind(v.code, v.name, v.category, v.phone, v.pay_from, v.statement_link, v.terms, v.match || defaultMatch(v.name), v.notes, now, me.id).run();
    await h.audit(db, me, 'suppliers.add', { name: v.name });
    return h.json({ ok: true, id: r.meta.last_row_id });
  }
  if (id && !action && m === 'PATCH') {
    const b = await h.body(request);
    const v = fields({ ...(await db.prepare('SELECT * FROM suppliers WHERE id = ?').bind(id).first() || h.fail(404, 'Not found.')), ...b });
    if (!v.name) h.fail(400, 'Type the supplier name.');
    await db.prepare(`UPDATE suppliers SET code = ?, name = ?, category = ?, phone = ?, pay_from = ?, statement_link = ?, terms = ?, match = ?, notes = ?, active = ?, edited = 1, updated_at = ? WHERE id = ?`)
      .bind(v.code, v.name, v.category, v.phone, v.pay_from, v.statement_link, v.terms, v.match, v.notes, 'active' in b ? (b.active ? 1 : 0) : 1, now, id).run();
    await h.audit(db, me, 'suppliers.edit', { id });
    return h.json({ ok: true });
  }
  if (id && action === 'items' && m === 'POST') {
    const b = await h.body(request);
    const item = h.str(b.item, 200);
    const qty = Number(b.qty) || null, price = Number(b.price) || null;
    if (!item || !price) h.fail(400, 'Type the item and its price.');
    await db.prepare(`INSERT INTO supplier_items (supplier_id, date, item, unit, qty, price, total, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'site', ?)`)
      .bind(id, h.isDate(b.date) ? b.date : now.slice(0, 10), item, h.str(b.unit, 40) || null, qty, price, qty ? Math.round(qty * price * 100) / 100 : null, now).run();
    return h.json({ ok: true });
  }
  if (id && action === 'items' && m === 'DELETE') {
    await db.prepare('DELETE FROM supplier_items WHERE id = ? AND supplier_id = ?').bind(Number(parts[4]), id).run();
    return h.json({ ok: true });
  }
  if (id && action === 'link' && m === 'POST') {
    const b = await h.body(request);
    await db.prepare('UPDATE expenses SET supplier_id = ? WHERE id = ?').bind(b.unlink ? null : id, Number(b.expense_id)).run();
    await h.audit(db, me, 'suppliers.link', { id, expense: b.expense_id, unlink: !!b.unlink });
    return h.json({ ok: true });
  }
  if (m !== 'GET') h.fail(405, 'Not allowed.');
  const list = (await db.prepare('SELECT * FROM suppliers ORDER BY active DESC, name COLLATE NOCASE').all()).results;
  const all = await ledger(db, list);
  if (id) {
    const s = all.find((x) => x.id === id) || h.fail(404, 'Not found.');
    const items = (await db.prepare('SELECT * FROM supplier_items WHERE supplier_id = ? ORDER BY date DESC, id DESC').bind(id).all()).results;
    const invLines = (await db.prepare(`SELECT l.item, l.qty, l.unit, l.unit_price AS price, l.total, i.date, i.invoice_no FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id
      WHERE i.expense_id IN (${s.costs.map(() => '?').join(',') || 'NULL'}) ORDER BY i.date DESC`).bind(...s.costs.map((e) => e.id)).all().catch(() => ({ results: [] }))).results;
    return h.json({ supplier: s, items, invoiceLines: invLines });
  }
  return h.json({ suppliers: all.map(({ costs, ...s }) => s), import: await h.getSetting(db, 'suppliersImport') });
}
