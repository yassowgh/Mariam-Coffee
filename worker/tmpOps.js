// TEMPORARY (removed after use): read-only list of unlinked receipts and costs without a document.
export async function tmpOps(request, env) {
  const db = env.DB;
  const docs = (await db.prepare(`SELECT file_id, name, folder, link, status, total, invoice_date, supplier, detail FROM drive_files WHERE status IN ('no_cost', 'unclear') ORDER BY invoice_date, name`).all()).results;
  const costs = (await db.prepare(`SELECT e.id, e.name, e.amount, e.date, e.status, e.payee, c.name AS cat, a.name AS acc, e.import_ref
    FROM expenses e LEFT JOIN categories c ON c.id = e.category_id LEFT JOIN money_accounts a ON a.id = e.account_id
    WHERE e.deleted = 0 AND e.status = 'paid' AND e.date >= '2026-11-01' AND e.date <= '2026-12-31'
      AND NOT EXISTS (SELECT 1 FROM doc_links l WHERE l.expense_id = e.id) AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.expense_id = e.id)
      AND NOT EXISTS (SELECT 1 FROM drive_files d WHERE d.expense_id = e.id) AND (e.receipt IS NULL OR e.receipt = '')
      AND coalesce(c.name, '') NOT LIKE 'Salar%' ORDER BY e.date, e.id`).all()).results;
  return { docs, costs };
}
