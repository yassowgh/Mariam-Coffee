// TEMPORARY (removed after use): delete the second croissant bill (#823, a copy of paid #804); its To pay row is ignored.
export async function tmpOps(request, env) {
  const db = env.DB;
  const b = await request.json().catch(() => ({}));
  if (b.action === 'del823') {
    const now = new Date().toISOString();
    const e = await db.prepare("UPDATE expenses SET deleted = 1, updated_at = ? WHERE id = 823 AND status <> 'paid' AND name LIKE '%الكروسان%'").bind(now).run();
    const t = await db.prepare("UPDATE topay_rows SET status = 'ignored', detail = 'Same bill as #804 (already paid): bill #823 deleted on the owner''s word.', changed_at = ? WHERE expense_id = 823").bind(now).run();
    const left = (await db.prepare("SELECT id, status, deleted FROM expenses WHERE id IN (804, 823)").all()).results;
    return { deleted: e.meta.changes, rows: t.meta.changes, left };
  }
  return { error: 'unknown action' };
}
