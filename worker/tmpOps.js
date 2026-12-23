// TEMPORARY (removed after use): run the supplier payments sync and the Drive re-match now, and report.
export async function tmpOps(request, env) {
  const db = env.DB;
  const b = await request.json().catch(() => ({}));
  const { jobHelpers } = await import('./staff.js');
  const h = await jobHelpers(env);
  const out = {};
  if (b.action === 'restore') {
    // the owner: bring back every cost deleted on 21 Dec when the November rows left the expenses sheet
    const rows = (await db.prepare(`SELECT key, expense_id FROM sheet_rows WHERE status = 'removed' AND changed_at >= '2026-12-21T21:40' AND detail LIKE '%was deleted.'`).all()).results;
    let n = 0;
    for (const r of rows) {
      const x = await db.prepare("UPDATE expenses SET deleted = 0, updated_at = ? WHERE id = ? AND deleted = 1 AND import_ref = ?").bind(new Date().toISOString(), r.expense_id, 'sheet:' + r.key).run();
      n += x.meta.changes;
      await db.prepare("UPDATE sheet_rows SET detail = ? WHERE key = ?").bind(`Row no longer in the sheet; its cost #${r.expense_id} kept (the owner's choice, 23 Dec).`, r.key).run();
    }
    out.restored = n; out.rows = rows.length;
    const { runDriveImport } = await import('./driveInvoices.js');
    out.drive = await runDriveImport(env);
    out.dups = (await db.prepare(`SELECT a.id, a.name, a.amount, a.date, a.import_ref, b.id AS b_id, b.name AS b_name, b.date AS b_date, b.import_ref AS b_ref FROM expenses a JOIN expenses b
      ON b.id > a.id AND abs(a.amount - b.amount) <= 1 AND a.deleted = 0 AND b.deleted = 0 AND a.date <> '' AND b.date <> '' AND abs(julianday(a.date) - julianday(b.date)) <= 3
      WHERE (a.import_ref LIKE 'sheet:%' AND b.import_ref LIKE 'supplierpay:%') OR (b.import_ref LIKE 'sheet:%' AND a.import_ref LIKE 'supplierpay:%')
        OR (a.import_ref LIKE 'sheet:%' AND b.import_ref LIKE 'sheet:%' AND a.name = b.name AND a.date = b.date AND a.amount > 100)`).all()).results;
  }
  if (b.action === 'run') {
    const owner = await db.prepare("SELECT * FROM users WHERE (',' || roles || ',') LIKE '%,owner,%' ORDER BY id LIMIT 1").first();
    const { importSuppliers } = await import('./suppliers.js');
    out.suppliers = await importSuppliers(env, h, owner);
    const { runDriveImport } = await import('./driveInvoices.js');
    out.drive = await runDriveImport(env);
  }
  out.payments = (await db.prepare(`SELECT p.tab, p.ref, p.date, p.amount, p.usd, p.status, p.expense_id, p.detail, e.name AS e_name, e.date AS e_date, e.category_id, c.name AS cat, a.name AS acc
    FROM supplier_payments p LEFT JOIN expenses e ON e.id = p.expense_id LEFT JOIN categories c ON c.id = e.category_id LEFT JOIN money_accounts a ON a.id = e.account_id ORDER BY p.tab, p.date`).all().catch(() => ({ results: [] }))).results;
  out.docs = (await db.prepare(`SELECT status, COUNT(*) AS n FROM drive_files GROUP BY status`).all()).results;
  out.unlinked = (await db.prepare(`SELECT name, folder, status, total, invoice_date, supplier, detail FROM drive_files WHERE status NOT IN ('saved', 'matched', 'skipped') ORDER BY invoice_date`).all()).results;
  out.deadLinks = (await db.prepare(`SELECT d.name, d.status, d.expense_id FROM drive_files d JOIN expenses e ON e.id = d.expense_id WHERE e.deleted = 1`).all()).results;
  return out;
}
