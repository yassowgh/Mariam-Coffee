// TEMPORARY (removed after use): a throwaway viewer account to test the read-only role.
import { hashPassword } from './auth.js';
export async function tmpOps(request, env) {
  const db = env.DB;
  const b = await request.json().catch(() => ({}));
  if (b.action === 'mk') {
    await db.prepare("DELETE FROM users WHERE username = 'diag_tmp_viewer'").run();
    await db.prepare("INSERT INTO users (username, name, roles, pass, created_at, active) VALUES ('diag_tmp_viewer', 'Diag viewer', 'viewer', ?, ?, 1)").bind(await hashPassword(String(b.pw)), new Date().toISOString()).run();
    return { ok: true };
  }
  const u = await db.prepare("SELECT id FROM users WHERE username = 'diag_tmp_viewer'").first();
  if (u) { await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id).run(); await db.prepare('DELETE FROM users WHERE id = ?').bind(u.id).run(); }
  return { removed: !!u };
}
