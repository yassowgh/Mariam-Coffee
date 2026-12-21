// TEMPORARY (removed after use): the two Mali Müşavir establishment bills → 50,000 TL each, paid 28 Aug 2026 (owner's word).
export async function tmpOps(request, env) {
  const db = env.DB;
  const b = await request.json().catch(() => ({}));
  const pick = "deleted = 0 AND name LIKE 'Company Establishment - Mali M%avir Fees%' AND amount = 40000";
  if (b.action === 'look') return { rows: (await db.prepare(`SELECT id, name, amount, date, due_date, status, paid_date, account_id FROM expenses WHERE deleted = 0 AND name LIKE 'Company Establishment%'`).all()).results };
  if (b.action === 'pay') {
    const now = new Date().toISOString();
    const r = await db.prepare(`UPDATE expenses SET amount = 50000, status = 'paid', paid_date = '2026-08-28', account_id = NULL, updated_at = ? WHERE ${pick} AND status <> 'paid'`).bind(now).run();
    return { changed: r.meta.changes, rows: (await db.prepare(`SELECT id, name, amount, date, due_date, status, paid_date FROM expenses WHERE deleted = 0 AND name LIKE 'Company Establishment%'`).all()).results };
  }
  return { error: 'unknown action' };
}
