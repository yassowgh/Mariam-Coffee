// TEMPORARY (removed after use): unpaid bills vs payments already recorded (expenses log), and duplicate "to pay" bills.
export async function tmpOps(request, env) {
  const db = env.DB;
  const b = await request.json().catch(() => ({}));
  const now = new Date().toISOString();
  if (b.action === 'fixrows') {
    for (const [key, id] of Object.entries(b.rows || {})) await db.prepare("UPDATE topay_rows SET status = 'bill', expense_id = ?, detail = NULL, changed_at = ? WHERE key LIKE ?").bind(id, now, key + '%').run();
    return { rows: (await db.prepare("SELECT row_no, status, expense_id FROM topay_rows WHERE row_no IN (24, 25, 26)").all()).results };
  }
  if (b.action === 'apply') {
    const done = [];
    for (const p of b.pairs || []) {
      const bill = await db.prepare('SELECT * FROM expenses WHERE id = ? AND deleted = 0 AND status <> ?').bind(p.bill, 'paid').first();
      if (!bill) { done.push({ bill: p.bill, skipped: 'not an open bill' }); continue; }
      if (p.paid) {
        const paid = await db.prepare("SELECT * FROM expenses WHERE id = ? AND deleted = 0 AND status = 'paid'").bind(p.paid).first();
        if (!paid) { done.push({ bill: p.bill, skipped: 'payment not found' }); continue; }
      }
      // the bill is the same cost as the recorded payment (or a duplicate bill): it is removed (kept in deleted records)
      await db.prepare('UPDATE expenses SET deleted = 1, updated_at = ?, reason = substr(coalesce(reason, \'\') || ?, 1, 500) WHERE id = ?')
        .bind(now, p.paid ? ` · paid: same as cost #${p.paid} (from the expenses log)` : ' · duplicate bill', p.bill).run();
      if ((bill.import_ref || '').startsWith('topay:')) {
        await db.prepare("UPDATE topay_rows SET status = ?, expense_id = ?, detail = ?, changed_at = ? WHERE key = ?")
          .bind(p.paid ? 'paid' : 'removed', p.paid || null, p.paid ? `Paid: cost #${p.paid} in the expenses log.` : 'Duplicate bill removed.', now, bill.import_ref.slice(6)).run();
      }
      done.push({ bill: p.bill, ok: true });
    }
    return { done };
  }
  const bills = (await db.prepare(`SELECT e.id, e.name, e.amount, e.date, e.due_date, e.import_ref, e.created_at, c.name AS cat FROM expenses e LEFT JOIN categories c ON c.id = e.category_id
    WHERE e.deleted = 0 AND e.status <> 'paid' ORDER BY coalesce(e.due_date, e.date)`).all()).results;
  const out = [];
  for (const x of bills) {
    const cands = (await db.prepare(`SELECT e.id, e.name, e.amount, coalesce(e.paid_date, e.date) AS d, e.import_ref, c.name AS cat, a.name AS acc FROM expenses e
      LEFT JOIN categories c ON c.id = e.category_id LEFT JOIN money_accounts a ON a.id = e.account_id
      WHERE e.deleted = 0 AND e.status = 'paid' AND abs(e.amount - ?) <= 1 AND julianday(coalesce(e.paid_date, e.date)) - julianday(?) BETWEEN -30 AND 150`).bind(x.amount, x.due_date || x.date).all()).results;
    out.push({ ...x, cands });
  }
  const rows = (await db.prepare('SELECT key, row_no, status, expense_id, description, amount FROM topay_rows ORDER BY row_no').all()).results;
  return { bills: out, rows };
}
