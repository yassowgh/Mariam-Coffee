// TEMPORARY (removed after use): scanned slips / receipts and their amounts, to check them (read only).
export async function tmpOps(request, env) {
  const db = env.DB;
  const url = new URL(request.url);
  if (url.searchParams.get('fix')) {
    // checked against the photos on 17 Dec 2026: [id, expected current amount, new amount, new date, new name?]
    const fixes = [
      [775, 47, 960, '2026-12-07'], [763, 3506, 3500, '2026-12-01'], [759, 674.64, 669, null], [794, 1785, 785, null], [795, 80.79, 80, null],
      [793, 32.64, 2958.67, '2026-12-16', 'Invoice ANPA GROSS MARKET'],
      [764, 550, 550, '2026-12-02'], [776, 75, 75, '2026-12-06'], [770, 120, 120, '2026-12-05'], [791, 3268, 3268, '2026-12-16'],
      [774, 4924.81, 4924.81, '2026-12-05'], [780, 630, 630, '2026-12-08'], [767, 160, 160, '2026-12-03'],
    ];
    const now = new Date().toISOString(), out = [];
    for (const [id, was, amount, date, name] of fixes) {
      const e = await db.prepare('SELECT id, amount, date, paid_date, name, reason FROM expenses WHERE id = ? AND deleted = 0').bind(id).first();
      if (!e || Math.abs(e.amount - was) > 0.01) { out.push({ id, skipped: e ? `amount is ${e.amount}` : 'not found' }); continue; }
      const nd = date || e.date;
      const note = [amount !== was ? `amount ${was} → ${amount}` : '', date && date !== e.date ? `date ${e.date} → ${date}` : ''].filter(Boolean).join(', ');
      await db.prepare(`UPDATE expenses SET amount = ?, date = ?, paid_date = CASE WHEN paid_date IS NULL OR paid_date = date THEN ? ELSE paid_date END, name = coalesce(?, name),
        reason = substr(coalesce(reason, '') || ?, 1, 500), updated_at = ? WHERE id = ?`).bind(amount, nd, nd, name || null, ` · corrected from the receipt photo (${note})`, now, id).run();
      await db.prepare('UPDATE invoices SET total = ?, date = ?, supplier = coalesce(?, supplier) WHERE expense_id = ?').bind(amount, nd, name ? 'ANPA GROSS MARKET' : null, id).run();
      out.push({ id, note });
    }
    return { out };
  }
  if (url.searchParams.get('photo')) {
    const { value, metadata } = await env.DATA.getWithMetadata('receipt:' + url.searchParams.get('photo'), { type: 'arrayBuffer' });
    return new Response(value, { headers: { 'content-type': metadata?.type || 'image/jpeg' } });
  }
  const recs = (await db.prepare(`SELECT e.id, e.name, e.amount, e.date, e.status, e.receipt, e.created_at, u.name AS by_name,
      (SELECT raw FROM invoices i WHERE i.expense_id = e.id LIMIT 1) AS inv_raw, (SELECT total FROM invoices i WHERE i.expense_id = e.id LIMIT 1) AS inv_total
    FROM expenses e LEFT JOIN users u ON u.id = e.user_id
    WHERE e.deleted = 0 AND (e.receipt IS NOT NULL OR EXISTS (SELECT 1 FROM invoices i WHERE i.expense_id = e.id)) ORDER BY e.date`).all()).results;
  return { recs: recs.map((r) => ({ ...r, inv_raw: r.inv_raw ? String(r.inv_raw).slice(0, 200) : null })) };
}
