// TEMPORARY (removed after use): the owner said the sheet is the source: one sync that removes the costs of rows no longer in it.
export async function tmpOps(request, env) {
  const db = env.DB;
  const b = await request.json().catch(() => ({}));
  if (b.action === 'force') {
    const { jobHelpers } = await import('./staff.js');
    const h = await jobHelpers(env);
    const { syncSheet } = await import('./expenseSheet.js');
    const res = await syncSheet(env, h, { force: true });
    const del = (await db.prepare("SELECT COUNT(*) AS n, SUM(e.amount) AS t FROM sheet_rows s JOIN expenses e ON e.id = s.expense_id WHERE s.status = 'removed' AND s.changed_at >= ? AND e.deleted = 1").bind(new Date(Date.now() - 300e3).toISOString()).first());
    return { res, deleted: del };
  }
  return { error: 'unknown action' };
}
