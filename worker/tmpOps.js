// TEMPORARY (removed after use): the 22 November rows with no payment method → costs (owner: all costs, account unspecified).
export async function tmpOps(request, env) {
  const db = env.DB;
  const b = await request.json().catch(() => ({}));
  if (b.action === 'drive') {
    const { runDriveImport } = await import('./driveInvoices.js');
    const drive = await runDriveImport(env);
    const docs = (await db.prepare(`SELECT status, COUNT(*) AS n FROM drive_files GROUP BY status`).all()).results;
    const d23 = (await db.prepare(`SELECT name, status, total, detail FROM drive_files WHERE total IN (1320, 3271.28)`).all()).results;
    return { drive, docs, d23 };
  }
  if (b.action !== 'make') return { error: 'unknown action' };
  const now = new Date().toISOString();
  const cat = async (n) => (await db.prepare('SELECT id FROM categories WHERE name = ?').bind(n).first())?.id;
  const clean = await cat('Cleaning Materials'), bar = await cat('Bar Materials');
  if (!clean || !bar) return { error: 'category missing' };
  const owner = await db.prepare("SELECT id FROM users WHERE (',' || roles || ',') LIKE '%,owner,%' ORDER BY id LIMIT 1").first();
  const want = [36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 55, 56, 57, 58, 59];
  const rows = (await db.prepare(`SELECT * FROM sheet_rows WHERE status = 'removed' AND expense_id IS NULL AND changed_at >= '2026-12-21T21:40' AND date IN ('2026-11-22', '2026-11-23') AND amount IS NOT NULL
    AND row_no IN (${want.join(',')}) ORDER BY row_no`).all()).results;
  const made = [];
  for (const r of rows) {
    const c = r.row_no <= 48 ? clean : bar;
    const ins = await db.prepare(`INSERT INTO expenses (name, category_id, amount, date, status, paid_date, account_id, reason, kind, import_ref, created_at, user_id, currency)
      VALUES (?, ?, ?, ?, 'paid', ?, NULL, ?, 'regular', ?, ?, ?, 'TRY')`).bind((r.description || 'Expense').slice(0, 160), c, r.amount, r.date, r.date,
      `Expenses sheet row ${r.row_no} · ${r.category || ''} · no payment method in the sheet (account unspecified) · made on the owner's word (23 Dec)`.slice(0, 500), 'sheet:' + r.key, now, owner?.id || 0).run();
    await db.prepare('UPDATE sheet_rows SET expense_id = ?, detail = ? WHERE key = ?').bind(ins.meta.last_row_id, `Row no longer in the sheet; its cost #${ins.meta.last_row_id} made on the owner's word (23 Dec).`, r.key).run();
    made.push(`${r.row_no} ${r.description} ${r.amount} → #${ins.meta.last_row_id}`);
  }
  const { runDriveImport } = await import('./driveInvoices.js');
  const drive = await runDriveImport(env);
  const docs = (await db.prepare(`SELECT name, status, total, invoice_date, detail FROM drive_files WHERE invoice_date IN ('2026-11-22', '2026-11-23')`).all()).results;
  return { n: rows.length, made, drive, docs };
}
