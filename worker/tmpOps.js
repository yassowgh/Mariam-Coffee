// TEMPORARY (removed after use): scanned slips / receipts and their amounts, to check them (read only).
export async function tmpOps(request, env) {
  const db = env.DB;
  const url = new URL(request.url);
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
