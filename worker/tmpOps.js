// TEMPORARY (removed after use): undo what today's sheet changes did (bills marked paid / costs deleted because their rows "left" the sheet).
export async function tmpOps(request, env) {
  const db = env.DB;
  const b = await request.json().catch(() => ({}));
  const since = b.since || '2026-12-21';
  const paid = (await db.prepare(`SELECT t.key, t.description, t.amount, t.changed_at, t.detail, e.id, e.status, e.paid_date, e.deleted FROM topay_rows t JOIN expenses e ON e.id = t.expense_id
    WHERE t.detail LIKE 'Left the sheet%' AND t.changed_at >= ?`).bind(since).all()).results;
  const removed = (await db.prepare(`SELECT s.key, s.row_no, s.description, s.amount, s.changed_at, s.detail, s.expense_id FROM sheet_rows s WHERE s.status = 'removed' AND s.changed_at >= ?`).bind(since).all()).results;
  const toPayRemoved = (await db.prepare(`SELECT key, description, amount, changed_at, detail, expense_id FROM topay_rows WHERE status = 'removed' AND changed_at >= ?`).bind(since).all()).results;
  const status = { toPay: await db.prepare("SELECT value FROM settings WHERE key = 'toPayStatus'").first().catch(() => null), sheet: await db.prepare("SELECT value FROM settings WHERE key = 'expenseSheetStatus'").first().catch(() => null) };
  if (b.action === 'sync') {
    const { jobHelpers } = await import('./staff.js');
    const h = await jobHelpers(env);
    const { syncToPay } = await import('./toPay.js');
    const { syncSheet } = await import('./expenseSheet.js');
    const toPay = await syncToPay(env, h), sheet = await syncSheet(env, h);
    const bills = (await db.prepare("SELECT t.description, t.amount, t.status, e.id, e.status AS e_status, e.deleted FROM topay_rows t LEFT JOIN expenses e ON e.id = t.expense_id WHERE t.status IN ('bill', 'paid', 'incomplete', 'unmapped') AND t.seen_at >= ?").bind(new Date(Date.now() - 600e3).toISOString()).all()).results;
    return { toPay, sheet, bills };
  }
  if (b.action === 'fix4') {
    const now = new Date().toISOString();
    const out = {};
    // replaced in the sheet, not paid: the old bills go (the new ones from the edited rows stay)
    out.replaced = (await db.prepare("UPDATE expenses SET deleted = 1, status = 'scheduled', paid_date = NULL, updated_at = ? WHERE id IN (833, 845) AND import_ref LIKE 'topay:%'").bind(now).run()).meta.changes;
    await db.prepare("UPDATE topay_rows SET status = 'removed', detail = 'Changed in the sheet: replaced by the edited row.', changed_at = ? WHERE expense_id IN (833, 845) AND status = 'paid'").bind(now).run();
    // لجين: still to pay, its row's category was renamed
    out.lujain = (await db.prepare("UPDATE expenses SET status = 'scheduled', paid_date = NULL, updated_at = ? WHERE id = 824 AND status = 'paid'").bind(now).run()).meta.changes;
    await db.prepare("UPDATE topay_rows SET status = 'removed', detail = 'Row changed in the sheet: its bill moved to the new row.', changed_at = ? WHERE expense_id = 824 AND status = 'paid'").bind(now).run();
    const nr = await db.prepare("SELECT key FROM topay_rows WHERE status = 'unmapped' AND description LIKE '%لجين%' LIMIT 1").first();
    if (nr) {
      await db.prepare("UPDATE topay_rows SET status = 'bill', expense_id = 824, detail = 'Row changed in the sheet: same bill.', changed_at = ? WHERE key = ?").bind(now, nr.key).run();
      await db.prepare("UPDATE expenses SET import_ref = ? WHERE id = 824").bind('topay:' + nr.key).run();
    }
    // the croissant bill is #804 (paid): the third copy goes, its row is ignored
    out.croissant = (await db.prepare("UPDATE expenses SET deleted = 1, updated_at = ? WHERE id = 854 AND status <> 'paid'").bind(now).run()).meta.changes;
    await db.prepare("UPDATE topay_rows SET status = 'ignored', detail = 'Same bill as #804 (already paid).', changed_at = ? WHERE expense_id = 854").bind(now).run();
    out.left = (await db.prepare("SELECT id, status, deleted, amount FROM expenses WHERE id IN (804, 824, 833, 845, 854, 855, 856)").all()).results;
    return out;
  }
  if (b.action === 'look') return { paid, removed, toPayRemoved, status };
  if (b.action === 'undo') {
    const now = new Date().toISOString();
    let bills = 0, costs = 0;
    for (const p of paid) {
      await db.prepare("UPDATE expenses SET status = 'scheduled', paid_date = NULL, updated_at = ? WHERE id = ? AND status = 'paid'").bind(now, p.id).run();
      await db.prepare("UPDATE topay_rows SET status = 'bill', detail = NULL, changed_at = ? WHERE key = ?").bind(now, p.key).run();
      bills++;
    }
    for (const r of removed) {
      if (r.expense_id && /cost #\d+ was deleted/.test(r.detail || '')) { await db.prepare('UPDATE expenses SET deleted = 0, updated_at = ? WHERE id = ? AND import_ref = ?').bind(now, r.expense_id, 'sheet:' + r.key).run(); costs++; }
      await db.prepare("UPDATE sheet_rows SET status = ?, detail = NULL, changed_at = ? WHERE key = ?").bind(r.expense_id && /cost #/.test(r.detail || '') ? 'imported' : 'unmapped', now, r.key).run();
    }
    return { bills, costs };
  }
  return { error: 'unknown action' };
}
