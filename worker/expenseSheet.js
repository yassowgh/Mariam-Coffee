// The expenses sheet (Google Sheets, tab "سجل المصروفات والمدفوعات") is the list of the café's costs from 18 Nov 2026.
// Every hour each row becomes a cost here (paid, from the account in the "payment" column):
//   imported    a new cost was made for the row
//   linked      the same cost was already here (same amount ±1 TL within 3 days): the row points to it, nothing added
//   check       several costs could be the same one: someone chooses in Accounting → Reconciliation
//   incomplete  no date, no TL amount (USD only) or no payment method: waits until the row is completed
//   unmapped    its category or payment method is not linked to a category / account yet (set in Reconciliation)
//   removed     the row is no longer in the sheet: a cost made for it is deleted (kept in the deleted records)
// A row that is edited in the sheet counts as removed + new. Invoices from Google Drive are attached to these costs as
// proof (see driveInvoices.js); Reconciliation shows costs without proof and proof without a cost.

export const SHEET_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS doc_links (file_id TEXT NOT NULL, expense_id INTEGER NOT NULL, PRIMARY KEY (file_id, expense_id))`,
  `CREATE TABLE IF NOT EXISTS sheet_rows (key TEXT PRIMARY KEY, row_no INTEGER, date TEXT, category TEXT, description TEXT, method TEXT,
    amount REAL, usd REAL, notes TEXT, status TEXT NOT NULL, expense_id INTEGER, detail TEXT, seen_at TEXT, changed_at TEXT)`,
];
export const SHEET_ROUTES = ['reconcile'];
export const DEFAULT_SHEET = { id: '1YfeKeB9n28T6kBoKRzKE2nEKJToUdyYD6iErxDrTXT4', tab: 'سجل المصروفات والمدفوعات', catMap: {}, accMap: {} };
const LIVE = ['imported', 'linked', 'check', 'incomplete', 'unmapped', 'ignored'];

// the sheet's categories → the categories used here (the first one that exists)
const CAT_GUESS = {
  'قهوة': ['Bar Materials', 'Coffee beans'], 'الكترونيات': ['Bar/Kitchen Tools'], 'صيانة': ['Fix & Repair', 'Repairs & maintenance'],
  'ماء شرب': ['Bar Materials', 'Water'], 'مياه غازية': ['Bar Materials'], 'أكواب وتغليف': ['Ambalaj - Packaging', 'Cups & packaging'],
  'فواتير': ['Utilities Bills'], 'رواتب': ['Salaries'], 'مخبوزات وحلويات': ['Sweets Orders', 'Pastries & food supplies'],
  'مشتريات للبار': ['Bar Materials'], 'ضرائب': ['Taxes & Finance'], 'redbull': ['Bar Materials'],
  'مشتريات متنوعة للمقهى': ['Cleaning Materials', 'Cleaning supplies'], 'المشاور المالي': ['Recurring Services / Fees'],
  'مشروع الفطور': ['Breakfast Materials'], 'حليب ومشتقاته': ['Bar Materials', 'Milk & dairy'],
};
// lower case without accents; Arabic letters are kept whole (NFD would split the hamza off أ ئ ؤ)
export const fold = (s) => String(s || '').toLocaleLowerCase('tr').normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').replace(/ı/g, 'i').replace(/\s+/g, ' ').trim();
const CAT_GUESS_F = Object.fromEntries(Object.entries(CAT_GUESS).map(([k, v]) => [fold(k), v]));

/** CSV (RFC 4180, quotes and line breaks inside quotes). */
export function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; continue; }
    if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
export const money = (v) => { const t = String(v || '').replace(/[^\d.,-]/g, ''); if (!t) return null; const n = Number(t.replace(/,/g, '')); return Number.isFinite(n) && n !== 0 ? Math.round(n * 100) / 100 : null; };
export const isoDate = (v) => { const m = String(v || '').trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/); return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null; };
export async function sha(s) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join(''); }

/** The index of the header row (the one with "التاريخ" / "تصنيف المصروف" / "Date"); rows after it are data.
 *  Asked with headers=0 so Google does not merge the first rows into one header row (that hid the first data row). */
export function headerIndex(csv) {
  const i = csv.findIndex((r) => r.some((c) => /^\s*(التاريخ|date|tarih)\s*$/i.test(String(c || ''))) || r.filter((c) => /تصنيف|البيان|طريقة الدفع|المبلغ/.test(String(c || ''))).length >= 2);
  return i >= 0 ? i : 0;
}

export async function fetchSheet(cfg) {
  const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(cfg.id)}/gviz/tq?tqx=out:csv&headers=0&sheet=${encodeURIComponent(cfg.tab)}`;
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (MariamCoffee expenses)' }, redirect: 'follow' });
  const text = await res.text();
  if (!res.ok || /^\s*<!doctype html|<html/i.test(text)) throw new Error('The sheet could not be read: share it “anyone with the link can view”, and check the tab name.');
  return parseCsv(text);
}

/** The rows of the sheet as costs (skipping the title row and the total row). */
export async function sheetRows(cfg) {
  const csv = await fetchSheet(cfg);
  const out = [], seen = new Map();
  const hi = headerIndex(csv);
  csv.forEach((r, i) => {
    if (i <= hi) return; // title and header rows
    const [d, no, cat, desc, method, tl, usd, notes] = r.map((x) => String(x || '').replace(/\s+/g, ' ').trim());
    if (/الإجمالي|total/i.test(d) || (!cat && !desc && !tl && !usd)) return;
    out.push({ row_no: i + 1, rawDate: d, date: isoDate(d), invoice_no: no, category: cat, description: desc, method, amount: money(tl), usd: money(usd), notes });
  });
  for (const r of out) {
    const base = await sha(JSON.stringify([r.rawDate, r.category, r.description, r.method, r.amount, r.usd, r.notes]));
    const n = (seen.get(base) || 0) + 1; seen.set(base, n); // two identical rows are two costs
    r.key = `${base}#${n}`;
  }
  return out;
}

export async function catalog(db) {
  return {
    cats: (await db.prepare('SELECT id, name FROM categories WHERE active = 1').all()).results,
    accs: (await db.prepare('SELECT id, name, type FROM money_accounts WHERE active = 1').all()).results,
  };
}
/** Category id for a sheet category: the owner's choice, else the first existing guess. */
export function catFor(cfg, cats, label) {
  const k = fold(label);
  if (cfg.catMap?.[k]) return Number(cfg.catMap[k]) || null;
  const exact = cats.find((c) => fold(c.name) === k);
  if (exact) return exact.id;
  for (const n of CAT_GUESS_F[k] || []) { const c = cats.find((x) => fold(x.name) === fold(n)); if (c) return c.id; }
  return null;
}
/** Account id for a payment method: the owner's choice, else by its words (CASH → cash, EMA GRUP → EMA - Ziraat …). */
export function accFor(cfg, accs, label) {
  const k = fold(label);
  if (!k) return null;
  if (cfg.accMap?.[k]) return Number(cfg.accMap[k]) || null;
  if (/^cash|nakit|نقد|كاش/.test(k)) { const c = accs.find((a) => a.type === 'cash' && /try|tl|cash/i.test(a.name)) || accs.find((a) => a.type === 'cash'); return c?.id || null; }
  const words = k.split(/[^a-z0-9؀-ۿ]+/).filter((w) => w.length >= 3 && !['bank', 'acc', 'account', 'hesap'].includes(w));
  // a whole word counts double: "isra" is the account "İsra - Kuveyt Türk", not "Loan from Israa"
  const score = (name) => { const n = fold(name), toks = n.split(/[^a-z0-9\u0600-\u06ff]+/); return words.reduce((t, w) => t + (toks.includes(w) ? 2 : n.includes(w) ? 1 : 0), 0); };
  const hits = accs.map((a) => ({ id: a.id, n: score(a.name) })).filter((x) => x.n).sort((a, b) => b.n - a.n);
  return hits.length && (hits.length === 1 || hits[0].n > hits[1].n) ? hits[0].id : null;
}

/** Read the sheet and bring the costs up to date. */
export async function syncSheet(env, h) {
  const db = env.DB;
  await db.batch(SHEET_SCHEMA.map((q) => db.prepare(q)));
  const cfg = { ...DEFAULT_SHEET, ...((await h.getSetting(db, 'expenseSheet')) || {}) };
  if (cfg.enabled === false) return { skipped: 'turned off' };
  // the new company's account (the owner asked for it): "MARIAM CO BANK ACC." in the sheet
  if (!(await db.prepare("SELECT id FROM money_accounts WHERE name = 'Mariam Co - Türkiye Finans'").first())) {
    await db.prepare("INSERT INTO money_accounts (name, type, active, created_at) VALUES ('Mariam Co - Türkiye Finans', 'bank', 1, ?)").bind(h.nowIso()).run().catch(() => {});
    const a = await db.prepare("SELECT id FROM money_accounts WHERE name = 'Mariam Co - Türkiye Finans'").first();
    if (a && !cfg.accMap?.[fold('MARIAM CO BANK ACC.')]) { cfg.accMap = { ...(cfg.accMap || {}), [fold('MARIAM CO BANK ACC.')]: a.id }; await h.setSetting(db, 'expenseSheet', cfg); }
  }
  const rows = await sheetRows(cfg);
  const { cats, accs } = await catalog(db);
  const known = new Map((await db.prepare('SELECT * FROM sheet_rows').all()).results.map((r) => [r.key, r]));
  const owner = await db.prepare("SELECT id FROM users WHERE (',' || roles || ',') LIKE '%,owner,%' ORDER BY id LIMIT 1").first();
  const now = h.nowIso();
  const res = { rows: rows.length, imported: 0, linked: 0, check: 0, incomplete: 0, unmapped: 0, removed: 0 };
  const taken = new Set((await db.prepare("SELECT expense_id FROM sheet_rows WHERE expense_id IS NOT NULL AND status IN ('imported', 'linked')").all()).results.map((r) => r.expense_id));
  const save = (r, status, extra = {}) => db.prepare(`INSERT INTO sheet_rows (key, row_no, date, category, description, method, amount, usd, notes, status, expense_id, detail, seen_at, changed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET row_no = excluded.row_no, status = excluded.status, expense_id = excluded.expense_id,
    detail = excluded.detail, seen_at = excluded.seen_at, changed_at = CASE WHEN sheet_rows.status = excluded.status THEN sheet_rows.changed_at ELSE excluded.changed_at END`)
    .bind(r.key, r.row_no, r.date, r.category, r.description, r.method, r.amount, r.usd, r.notes, status, extra.expense_id ?? null, extra.detail ?? null, now, now).run();

  for (const r of rows) {
    const k = known.get(r.key);
    if (k && ['imported', 'linked', 'ignored'].includes(k.status)) {
      await db.prepare('UPDATE sheet_rows SET row_no = ?, seen_at = ? WHERE key = ?').bind(r.row_no, now, r.key).run();
      continue;
    }
    if (k && k.status === 'check' && !k.detail?.startsWith('Several')) { await db.prepare('UPDATE sheet_rows SET row_no = ?, seen_at = ? WHERE key = ?').bind(r.row_no, now, r.key).run(); res.check++; continue; }
    const missing = [!r.date && 'no date', !r.amount && (r.usd ? `only a USD amount ($${r.usd}): write the TL amount` : 'no amount'), !r.method && 'no payment method'].filter(Boolean);
    if (missing.length) { await save(r, 'incomplete', { detail: missing.join('; ') }); res.incomplete++; continue; }
    const cat = catFor(cfg, cats, r.category), acc = accFor(cfg, accs, r.method);
    if (!cat || !acc) { await save(r, 'unmapped', { detail: [!cat && `category “${r.category || '(empty)'}” is not linked to a category`, !acc && `payment “${r.method}” is not linked to an account`].filter(Boolean).join('; ') }); res.unmapped++; continue; }
    // the same cost already here (entered by hand, from the Notion import or from a Drive invoice)?
    const cands = (await db.prepare(`SELECT e.id, e.name, e.amount, e.date, e.import_ref, (SELECT i.raw FROM invoices i WHERE i.expense_id = e.id LIMIT 1) AS inv_raw
      FROM expenses e WHERE e.deleted = 0 AND (e.import_ref IS NULL OR e.import_ref NOT LIKE 'sheet:%') AND abs(e.amount - ?) <= 1
      AND (abs(julianday(coalesce(e.paid_date, e.date)) - julianday(?)) <= 3
        OR (substr(coalesce(e.import_ref, ''), 1, 6) = 'topay:' AND julianday(?) - julianday(e.date) BETWEEN -3 AND 45))`).bind(r.amount, r.date, r.date).all()).results.filter((e) => !taken.has(e.id));
    if (cands.length === 1) {
      const e = cands[0];
      // a cost made earlier from a Drive invoice takes the sheet's category, account and date (the sheet is the reference)
      // a bill from the "to pay" tab: the sheet row is its payment
      if ((e.import_ref || '').startsWith('topay:')) await db.prepare("UPDATE expenses SET status = 'paid', paid_date = ?, account_id = ?, updated_at = ? WHERE id = ?").bind(r.date, acc, now, e.id).run();
      else if (/"drive"/.test(e.inv_raw || '')) await db.prepare("UPDATE expenses SET category_id = ?, account_id = ?, status = 'paid', paid_date = ?, date = ?, updated_at = ? WHERE id = ?").bind(cat, acc, r.date, r.date, now, e.id).run();
      taken.add(e.id);
      await save(r, 'linked', { expense_id: e.id, detail: `Already recorded: #${e.id} “${e.name}” (${e.amount} TL, ${e.date}).` }); res.linked++; continue;
    }
    if (cands.length > 1) { await save(r, 'check', { detail: `Several costs could be this row: ${cands.map((e) => `#${e.id} “${e.name}” ${e.amount} TL ${e.date}`).join('; ')}. Choose one, or make a new cost.` }); res.check++; continue; }
    const ins = await db.prepare(`INSERT INTO expenses (name, category_id, amount, date, status, paid_date, account_id, reason, kind, import_ref, created_at, user_id, currency)
      VALUES (?, ?, ?, ?, 'paid', ?, ?, ?, 'regular', ?, ?, ?, 'TRY')`)
      .bind((r.description || r.category || 'Expense').slice(0, 160), cat, r.amount, r.date, r.date, acc,
        [`Expenses sheet row ${r.row_no}`, r.category, r.usd ? `$${r.usd}` : '', r.invoice_no ? `invoice ${r.invoice_no}` : '', r.notes].filter(Boolean).join(' · ').slice(0, 500),
        'sheet:' + r.key, now, owner?.id || 0).run();
    taken.add(ins.meta.last_row_id);
    await save(r, 'imported', { expense_id: ins.meta.last_row_id }); res.imported++;
  }
  // rows gone from the sheet (deleted or edited): their own costs are deleted
  const current = new Set(rows.map((r) => r.key));
  for (const k of known.values()) {
    if (current.has(k.key) || !LIVE.includes(k.status)) continue;
    if (k.status === 'imported' && k.expense_id) await db.prepare('UPDATE expenses SET deleted = 1, updated_at = ? WHERE id = ? AND import_ref = ?').bind(now, k.expense_id, 'sheet:' + k.key).run();
    await db.prepare("UPDATE sheet_rows SET status = 'removed', detail = ?, changed_at = ? WHERE key = ?").bind(k.status === 'imported' ? `Row no longer in the sheet: its cost #${k.expense_id} was deleted.` : 'Row no longer in the sheet.', now, k.key).run();
    res.removed++;
  }
  await h.setSetting(db, 'expenseSheetStatus', { at: now, ok: true, ...res });
  return res;
}


/** A sheet row's fix, from Reconciliation or the "To fix" tab: link to a cost, make a new cost, not a cost, or look again. */
export async function rowAction(env, h, me, key, b) {
  const db = env.DB;
  const cfg = { ...DEFAULT_SHEET, ...((await h.getSetting(db, 'expenseSheet')) || {}) };
  const row = await db.prepare('SELECT * FROM sheet_rows WHERE key = ?').bind(key).first();
  if (!row) h.fail(404, 'Row not found.');
  const now = h.nowIso();
  if (b.action === 'link') {
    const e = await db.prepare('SELECT id, name FROM expenses WHERE id = ? AND deleted = 0').bind(Number(b.expense_id)).first();
    if (!e) h.fail(404, 'That cost does not exist.');
    await db.prepare("UPDATE sheet_rows SET status = 'linked', expense_id = ?, detail = ?, changed_at = ? WHERE key = ?").bind(e.id, `Linked by ${me.name} to #${e.id} “${e.name}”.`, now, key).run();
  } else if (b.action === 'new') {
    await db.prepare("UPDATE sheet_rows SET status = 'check', detail = 'new', changed_at = ? WHERE key = ?").bind(now, key).run();
    // a new cost even though similar ones exist
    const { cats, accs } = await catalog(db);
    const cat = catFor(cfg, cats, row.category), acc = accFor(cfg, accs, row.method);
    if (!cat || !acc || !row.amount || !row.date) h.fail(400, 'The row is not complete or its category / payment is not linked yet.');
    const ins = await db.prepare(`INSERT INTO expenses (name, category_id, amount, date, status, paid_date, account_id, reason, kind, import_ref, created_at, user_id, currency)
      VALUES (?, ?, ?, ?, 'paid', ?, ?, ?, 'regular', ?, ?, ?, 'TRY')`).bind((row.description || row.category || 'Expense').slice(0, 160), cat, row.amount, row.date, row.date, acc,
      `Expenses sheet row ${row.row_no} · ${row.category || ''}`.slice(0, 500), 'sheet:' + key, now, me.id).run();
    await db.prepare("UPDATE sheet_rows SET status = 'imported', expense_id = ?, detail = ?, changed_at = ? WHERE key = ?").bind(ins.meta.last_row_id, `New cost made by ${me.name}.`, now, key).run();
  } else if (b.action === 'ignore') {
    await db.prepare("UPDATE sheet_rows SET status = 'ignored', detail = ?, changed_at = ? WHERE key = ?").bind(`Not a cost (marked by ${me.name}).`, now, key).run();
  } else if (b.action === 'reset') {
    await db.prepare("UPDATE sheet_rows SET status = 'unmapped', expense_id = NULL, detail = NULL, changed_at = ? WHERE key = ?").bind(now, key).run();
  } else h.fail(400, 'Unknown action.');
  await h.audit(db, me, 'reconcile.row', { key, action: b.action, expense: b.expense_id });
}

// ---------------------------------------------------------------- Accounting → Reconciliation
//   GET  /api/reconcile                      rows, costs without proof, proof without a cost, mappings
//   POST /api/reconcile/sync                 read the sheet now
//   PUT  /api/reconcile/settings             { id?, tab?, catMap?, accMap?, enabled? }
//   POST /api/reconcile/row/<key>            { action: 'link', expense_id } | { action: 'new' } | { action: 'ignore' } | { action: 'reset' }
export async function handleReconcile({ sub, request, env, me, h }) {
  const db = env.DB;
  h.need(me, 'accountant');
  await db.batch(SHEET_SCHEMA.map((q) => db.prepare(q)));
  const m = request.method;
  const parts = new URL(request.url).pathname.replace(/^\/management/, '').split('/').filter(Boolean);
  const cfg = { ...DEFAULT_SHEET, ...((await h.getSetting(db, 'expenseSheet')) || {}) };
  if (sub === 'sync' && m === 'POST') {
    try { return h.json({ ok: true, ...(await syncSheet(env, h)) }); } catch (e) { await h.setSetting(db, 'expenseSheetStatus', { at: h.nowIso(), ok: false, error: e.message }); h.fail(502, e.message); }
  }
  if (sub === 'settings' && m === 'PUT') {
    const b = await h.body(request);
    const next = { ...cfg };
    if (b.sheet) { const id = String(b.sheet).match(/\/d\/([\w-]{20,})/)?.[1] || String(b.sheet).match(/^[\w-]{20,}$/)?.[0]; if (!id) h.fail(400, 'Paste the sheet link.'); next.id = id; }
    if (b.tab) next.tab = h.str(b.tab, 100);
    if (b.catMap) next.catMap = Object.fromEntries(Object.entries(b.catMap).map(([k, v]) => [fold(k), Number(v) || 0]));
    if (b.accMap) next.accMap = Object.fromEntries(Object.entries(b.accMap).map(([k, v]) => [fold(k), Number(v) || 0]));
    if ('enabled' in b) next.enabled = b.enabled !== false;
    // mappings changed: rows waiting for them are looked at again on the next sync
    await db.prepare("UPDATE sheet_rows SET status = 'unmapped' WHERE status = 'unmapped'").run();
    await h.setSetting(db, 'expenseSheet', next);
    await h.audit(db, me, 'reconcile.settings', { tab: next.tab, cats: Object.keys(next.catMap || {}).length, accs: Object.keys(next.accMap || {}).length });
    let sync = null;
    try { sync = await syncSheet(env, h); } catch (e) { sync = { error: e.message }; }
    return h.json({ ok: true, sync });
  }
  if (sub === 'row' && m === 'POST') {
    await rowAction(env, h, me, decodeURIComponent(parts[3] || ''), await h.body(request));
    return h.json({ ok: true });
  }
  if (sub === 'doc' && m === 'POST') {
    const b = await h.body(request);
    const { attachToCost } = await import('./driveInvoices.js');
    const r = await attachToCost(env, h, me, decodeURIComponent(parts[3] || ''), b.expense_id);
    await h.audit(db, me, 'reconcile.doc', { file: parts[3], expense: b.expense_id });
    return h.json(r);
  }
  if (m !== 'GET') h.fail(405, 'Not allowed.');
  const { cats, accs } = await catalog(db);
  const rows = (await db.prepare(`SELECT s.*, e.name AS e_name, e.amount AS e_amount, e.date AS e_date, e.deleted AS e_deleted,
      (SELECT COUNT(*) FROM invoices i WHERE i.expense_id = s.expense_id) AS invoices,
      ((SELECT COUNT(*) FROM drive_files d WHERE d.expense_id = s.expense_id AND d.status IN ('saved', 'saved_unpaid', 'matched'))
        + (SELECT COUNT(*) FROM doc_links l WHERE l.expense_id = s.expense_id)) AS docs
    FROM sheet_rows s LEFT JOIN expenses e ON e.id = s.expense_id ORDER BY s.date DESC, s.row_no DESC`).all().catch(() => ({ results: [] }))).results;
  const docs = (await db.prepare(`SELECT file_id, name, folder, link, status, detail, supplier, total, invoice_date, expense_id FROM drive_files
    WHERE status IN ('no_cost', 'unclear', 'error') ORDER BY invoice_date DESC`).all().catch(() => ({ results: [] }))).results;
  const labels = (field) => [...new Set(rows.map((r) => r[field]).filter(Boolean))].sort();
  return h.json({
    sheet: { id: cfg.id, tab: cfg.tab, enabled: cfg.enabled !== false, link: `https://docs.google.com/spreadsheets/d/${cfg.id}/edit` },
    status: await h.getSetting(db, 'expenseSheetStatus'),
    categories: cats, accounts: accs,
    catMap: labels('category').map((l) => ({ label: l, id: catFor(cfg, cats, l), chosen: !!cfg.catMap?.[fold(l)] })),
    accMap: labels('method').map((l) => ({ label: l, id: accFor(cfg, accs, l), chosen: !!cfg.accMap?.[fold(l)] })),
    rows, docs, drive: !!(await h.getSetting(db, 'driveConfig'))?.folderId,
  });
}
