// TEMPORARY (removed after use): the owner's category links for the expenses sheet, costs for the November rows that left it, Drive re-match.
import { accFor, catFor, fold, syncSheet } from './expenseSheet.js';
export async function tmpOps(request, env) {
  const db = env.DB;
  const b = await request.json().catch(() => ({}));
  const { jobHelpers } = await import('./staff.js');
  const h = await jobHelpers(env);
  const now = new Date().toISOString();
  const out = {};
  const cats = () => db.prepare('SELECT id, name FROM categories WHERE active = 1').all().then((r) => r.results);
  const accs = (await db.prepare('SELECT id, name, type FROM money_accounts WHERE active = 1').all()).results;
  if (b.action === 'look') { out.cats = await cats(); out.accs = accs; return out; }
  if (b.action === 'apply') {
    // Rent: made if missing
    if (!(await cats()).some((c) => /^rent$/i.test(c.name))) await db.prepare('INSERT INTO categories (name, stock, created_at) VALUES (?, 0, ?)').bind('Rent', now).run();
    const list = await cats();
    const pick = (...names) => { for (const n of names) { const c = list.find((x) => x.name.toLowerCase() === n.toLowerCase()); if (c) return c.id; } return null; };
    const map = { 'خضار': pick('Bar Materials'), 'مصاريف أخرى': pick('Other'), 'اغراض تنظيف': pick('Cleaning Materials', 'Cleaning supplies'),
      'مواصلات': pick('Transport'), 'كارغو': pick('Transport'), 'فواكه': pick('Bar Materials'), 'تسويق': pick('Marketing'),
      'ايجار المقهى': pick('Rent'), 'المجمع': pick('Fix & Repair', 'Repairs & maintenance') };
    out.map = map;
    if (Object.values(map).some((v) => !v)) return { error: 'a category is missing', map, cats: list };
    const loanAcc = accs.find((a) => a.type === 'person_loan' && /isra|اسراء/i.test(a.name));
    out.loanAcc = loanAcc || null;
    const cfg = (await h.getSetting(db, 'expenseSheet')) || {};
    const before = JSON.parse(JSON.stringify(cfg));
    cfg.catMap = { ...(cfg.catMap || {}) }; for (const [k, v] of Object.entries(map)) cfg.catMap[fold(k)] = v;
    if (loanAcc) cfg.loanCats = { ...(cfg.loanCats || {}), [fold('دين اسراء')]: { account: loanAcc.id, category: pick('Transport') } };
    await h.setSetting(db, 'expenseSheet', cfg);
    await h.setSetting(db, 'expenseSheetBeforeCatLinks', before); // to undo
    out.sync = await syncSheet(env, h);
    // the November rows that left the sheet without a cost: a cost each (the owner's choice), or the cost already here
    const full = { ...cfg };
    const rows = (await db.prepare(`SELECT * FROM sheet_rows WHERE status = 'removed' AND expense_id IS NULL AND changed_at >= '2026-12-21T21:40' AND date IS NOT NULL AND date <> '' AND amount IS NOT NULL ORDER BY row_no`).all()).results;
    const owner = await db.prepare("SELECT id FROM users WHERE (',' || roles || ',') LIKE '%,owner,%' ORDER BY id LIMIT 1").first();
    out.made = []; out.linked = []; out.skipped = [];
    for (const r of rows) {
      let cat = catFor(full, list, r.category), acc = accFor(full, accs, r.method);
      const loan = full.loanCats?.[fold(r.category)];
      if (loan) { acc = loan.account; cat = loan.category; }
      if (!cat || !acc) { out.skipped.push(`${r.row_no} ${r.category} ${r.description} ${r.amount}: ${!cat ? 'category' : 'payment'} not linked`); continue; }
      const c = (await db.prepare(`SELECT id, name FROM expenses e WHERE deleted = 0 AND abs(amount - ?) <= 1 AND abs(julianday(coalesce(paid_date, date)) - julianday(?)) <= 3
        AND id NOT IN (SELECT expense_id FROM sheet_rows WHERE expense_id IS NOT NULL AND status IN ('imported', 'linked'))`).bind(r.amount, r.date).all()).results;
      if (c.length === 1) {
        await db.prepare("UPDATE sheet_rows SET expense_id = ?, detail = ? WHERE key = ?").bind(c[0].id, `Row no longer in the sheet; same cost as #${c[0].id} (kept).`, r.key).run();
        out.linked.push(`${r.row_no} ${r.description} ${r.amount} → #${c[0].id}`); continue;
      }
      const ins = await db.prepare(`INSERT INTO expenses (name, category_id, amount, date, status, paid_date, account_id, reason, kind, import_ref, created_at, user_id, currency)
        VALUES (?, ?, ?, ?, 'paid', ?, ?, ?, 'regular', ?, ?, ?, 'TRY')`).bind((r.description || r.category || 'Expense').slice(0, 160), cat, r.amount, r.date, r.date, acc,
        `Expenses sheet row ${r.row_no} · ${r.category || ''} · made after the row left the sheet (the owner's choice, 23 Dec)`.slice(0, 500), 'sheet:' + r.key, now, owner?.id || 0).run();
      await db.prepare("UPDATE sheet_rows SET expense_id = ?, detail = ? WHERE key = ?").bind(ins.meta.last_row_id, `Row no longer in the sheet; its cost #${ins.meta.last_row_id} made on the owner's word (23 Dec).`, r.key).run();
      out.made.push(`${r.row_no} ${r.date} ${r.description} ${r.amount} → #${ins.meta.last_row_id}`);
    }
    const { runDriveImport } = await import('./driveInvoices.js');
    out.drive = await runDriveImport(env);
  }
  out.docs = (await db.prepare('SELECT status, COUNT(*) AS n FROM drive_files GROUP BY status').all()).results;
  out.unlinked = (await db.prepare(`SELECT name, status, total, invoice_date, supplier, detail FROM drive_files WHERE status NOT IN ('saved', 'matched', 'skipped') ORDER BY invoice_date`).all()).results;
  out.rent = await db.prepare("SELECT s.status, s.expense_id, s.detail FROM sheet_rows s WHERE s.amount = 148500 AND s.status <> 'removed'").first();
  return out;
}
