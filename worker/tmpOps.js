// TEMPORARY (removed after use): run the supplier payments sync and the Drive re-match now, and report.
export async function tmpOps(request, env) {
  const db = env.DB;
  const b = await request.json().catch(() => ({}));
  const { jobHelpers } = await import('./staff.js');
  const h = await jobHelpers(env);
  const out = {};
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
