// TEMPORARY (removed after use): Basel's 32,000 TL of 16 Nov is his October salary (owner confirmed).
export async function tmpOps(request, env) {
  const db = env.DB;
  const e = await db.prepare("SELECT id, name, amount, date, paid_date, reason FROM expenses WHERE id = 444 AND deleted = 0").first();
  if (!e || e.amount !== 32000 || !/Basel/i.test(e.name)) return { error: 'not the expected record', e };
  await db.prepare("UPDATE expenses SET date = '2026-10-31', paid_date = coalesce(paid_date, '2026-11-16'), reason = substr(coalesce(reason, '') || ' · October 2026 salary (paid on 16 Nov)', 1, 500), updated_at = ? WHERE id = 444")
    .bind(new Date().toISOString()).run();
  return { before: e, after: await db.prepare('SELECT id, name, amount, date, paid_date, reason FROM expenses WHERE id = 444').first() };
}
