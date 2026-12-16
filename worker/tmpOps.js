// TEMPORARY (removed after use): Jawad's November records and pay, to show the calculation (read only).
export async function tmpOps(request, env) {
  const db = env.DB;
  const u = await db.prepare('SELECT id, name, pay_type, monthly_salary, rate, start_date FROM users WHERE id = 5').first();
  const history = (await db.prepare('SELECT * FROM pay_history WHERE user_id = 5 ORDER BY month').all().catch(() => ({ results: [] }))).results;
  const att = (await db.prepare("SELECT id, in_at, out_at, note, edited_by FROM attendance WHERE user_id = 5 AND in_at >= '2026-10-31T21:00:00Z' AND in_at < '2026-11-30T21:00:00Z' ORDER BY in_at").all()).results;
  const payroll = await db.prepare("SELECT month, closed_at FROM payroll WHERE month = '2026-11'").first().catch(() => null);
  return { u, history, att, payroll };
}
