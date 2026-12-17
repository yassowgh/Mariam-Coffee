// TEMPORARY (removed after use): Essa's first week (7-12 Nov 2026) from his schedule, and start date 7 Nov (owner confirmed).
export async function tmpOps(request, env) {
  const db = env.DB;
  const owner = await db.prepare("SELECT id FROM users WHERE (',' || roles || ',') LIKE '%,owner,%' ORDER BY id LIMIT 1").first();
  const now = new Date().toISOString();
  // local Istanbul (UTC+3) times → UTC
  const days = [['2026-11-07', '11:00', '20:00'], ['2026-11-08', '09:00', '18:00'], ['2026-11-09', '11:00', '20:00'], ['2026-11-10', '11:00', '20:00'], ['2026-11-11', '09:00', '18:00'], ['2026-11-12', '11:00', '20:00']];
  const utc = (d, t) => new Date(Date.parse(`${d}T${t}:00Z`) - 3 * 3600e3).toISOString();
  let added = 0;
  for (const [d, a, b] of days) {
    const inAt = utc(d, a), outAt = utc(d, b);
    const clash = await db.prepare('SELECT id FROM attendance WHERE user_id = 4 AND in_at < ? AND coalesce(out_at, in_at) > ?').bind(outAt, inAt).first();
    if (clash) continue;
    await db.prepare('INSERT INTO attendance (user_id, in_at, out_at, note, edited_by, edited_at) VALUES (4, ?, ?, ?, ?, ?)')
      .bind(inAt, outAt, 'Added by hand: first week, before he joined the WhatsApp group (times from his schedule)', owner?.id || null, now).run();
    added++;
  }
  await db.prepare("UPDATE users SET start_date = '2026-11-07' WHERE id = 4 AND username = 'essa'").run();
  return { added, essa: await db.prepare('SELECT id, name, start_date, pay_type, monthly_salary FROM users WHERE id = 4').first(),
    hist: (await db.prepare('SELECT * FROM pay_history WHERE user_id = 4').all()).results };
}
