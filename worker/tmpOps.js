// TEMPORARY (removed after use): look at the expenses-sheet rows and their costs (read only).
export async function tmpOps(request, env) {
  const db = env.DB;
  const b = await request.json().catch(() => ({}));
  if (b.action === 'inspect') {
    const rows = (await db.prepare(`SELECT s.key, s.row_no, s.date, s.category, s.description, s.amount, s.status, s.expense_id, s.detail,
      e.date AS e_date, e.paid_date AS e_paid, e.status AS e_status, e.name AS e_name, e.employee, e.employee_user_id, e.kind, e.import_ref,
      (SELECT i.raw LIKE '%"drive"%' FROM invoices i WHERE i.expense_id = e.id LIMIT 1) AS drive
      FROM sheet_rows s LEFT JOIN expenses e ON e.id = s.expense_id ORDER BY s.row_no`).all()).results;
    const users = (await db.prepare('SELECT id, name, active FROM users').all()).results;
    const payroll = (await db.prepare('SELECT * FROM payroll').all().catch(() => ({ results: [] }))).results;
    const bad = (await db.prepare("SELECT id, name, date, paid_date, amount, import_ref FROM expenses WHERE deleted = 0 AND (date NOT GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]' OR substr(date,6,2) > '12')").all()).results;
    return { rows, users, payroll, bad };
  }
  if (b.action === 'sync') {
    const { jobHelpers } = await import('./staff.js');
    const h = await jobHelpers(env);
    const { syncToPay } = await import('./toPay.js');
    const { syncSheet } = await import('./expenseSheet.js');
    return { toPay: await syncToPay(env, h), sheet: await syncSheet(env, h) };
  }
  return { error: 'unknown action' };
}
