// TEMPORARY (removed after use): the December rent record and its receipt photo (read only).
export async function tmpOps(request, env) {
  const db = env.DB;
  const url = new URL(request.url);
  const recs = (await db.prepare(`SELECT e.id, e.name, e.amount, e.fees, e.date, e.paid_date, e.status, e.reason, e.receipt, e.import_ref, e.created_at, u.name AS by_name, a.name AS acc,
      (SELECT raw FROM invoices i WHERE i.expense_id = e.id LIMIT 1) AS inv_raw, (SELECT total FROM invoices i WHERE i.expense_id = e.id LIMIT 1) AS inv_total
    FROM expenses e LEFT JOIN users u ON u.id = e.user_id LEFT JOIN money_accounts a ON a.id = e.account_id JOIN categories c ON c.id = e.category_id
    WHERE e.deleted = 0 AND c.name LIKE 'Rent%' AND e.date >= '2026-10-01' ORDER BY e.date`).all()).results;
  if (url.searchParams.get('photo')) {
    const { value, metadata } = await env.DATA.getWithMetadata('receipt:' + url.searchParams.get('photo'), { type: 'arrayBuffer' });
    return new Response(value, { headers: { 'content-type': metadata?.type || 'image/jpeg' } });
  }
  return { recs: recs.map((r) => ({ ...r, inv_raw: r.inv_raw ? String(r.inv_raw).slice(0, 1500) : null })) };
}
