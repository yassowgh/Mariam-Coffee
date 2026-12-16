// TEMPORARY (removed after use): test accounts for the sign-in / request flow, and every account's sign-in status (no passwords).
import { hashPassword } from './auth.js';
export async function tmpOps(request, env) {
  const db = env.DB;
  const b = await request.json().catch(() => ({}));
  if (b.action === 'mk') {
    for (const [u, roles] of [['diag_tmp_barista', 'barista'], ['diag_tmp_manager', 'manager']]) {
      await db.prepare('DELETE FROM users WHERE username = ?').bind(u).run();
      await db.prepare("INSERT INTO users (username, name, roles, pass, created_at, active, pay_type, monthly_salary) VALUES (?, ?, ?, ?, ?, 1, 'monthly', 27000)").bind(u, 'Diag ' + roles, roles, await hashPassword(String(b.pw)), new Date().toISOString()).run();
    }
    const bar = await db.prepare("SELECT id FROM users WHERE username = 'diag_tmp_barista'").first();
    await db.prepare("INSERT INTO attendance (user_id, in_at, out_at) VALUES (?, '2026-12-10T06:30:00Z', '2026-12-10T15:00:00Z')").bind(bar.id).run();
    return { ok: true };
  }
  if (b.action === 'rm') {
    const ids = (await db.prepare("SELECT id FROM users WHERE username IN ('diag_tmp_barista', 'diag_tmp_manager')").all()).results.map((r) => r.id);
    for (const id of ids) {
      await db.prepare('DELETE FROM attendance WHERE user_id = ?').bind(id).run();
      await db.prepare('DELETE FROM attendance_requests WHERE user_id = ?').bind(id).run().catch(() => {});
      await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id).run();
      await db.prepare('DELETE FROM users WHERE id = ?').bind(id).run();
    }
    return { removed: ids.length };
  }
  const users = (await db.prepare(`SELECT u.id, u.name, u.username, u.roles, u.active, u.must_change, u.email IS NOT NULL AND u.email <> '' AS has_email, u.pay_type,
    (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id) AS sessions, (SELECT MAX(in_at) FROM attendance a WHERE a.user_id = u.id) AS last_clock FROM users u ORDER BY u.id`).all()).results;
  return { users };
}
