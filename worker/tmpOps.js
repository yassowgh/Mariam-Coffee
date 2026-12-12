// TEMPORARY (removed after use): mark bills paid that the owner confirmed (Yaman, Walaa, Nakliyat).
export async function tmpOps(request, env) {
  const db = env.DB;
  const now = new Date().toISOString();
  const out = [];
  for (const id of [248, 329, 363]) {
    const e = await db.prepare('SELECT id, name, amount, status, due_date, date, reason FROM expenses WHERE id = ? AND deleted = 0').bind(id).first();
    if (!e || e.status === 'paid') { out.push({ id, skipped: e ? 'already paid' : 'not found' }); continue; }
    await db.prepare("UPDATE expenses SET status = 'paid', paid_date = ?, reason = substr(coalesce(reason, '') || ?, 1, 500), updated_at = ? WHERE id = ?")
      .bind(e.due_date || e.date, ' · paid (confirmed by the owner on 12 Dec 2026; account not given)', now, id).run();
    out.push({ id, name: e.name, amount: e.amount, paid: e.due_date || e.date });
  }
  // Yaman's salary rows in the "to pay" tab ($ only): paid
  const rows = await db.prepare("UPDATE topay_rows SET status = 'done', detail = 'Paid (confirmed by the owner: Yaman is all paid).', changed_at = ? WHERE status = 'incomplete' AND description LIKE '%يمان%'").bind(now).run();
  return { out, yamanRows: rows.meta.changes };
}
