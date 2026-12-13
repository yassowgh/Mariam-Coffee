// TEMPORARY (removed after use): a throwaway account to test signing in, and the logged server errors.
import { hashPassword } from './auth.js';
export async function tmpOps(request, env) {
  const db = env.DB;
  const b = await request.json().catch(() => ({}));
  if (b.action === 'mkuser') {
    await db.prepare("DELETE FROM users WHERE username = 'diag_tmp_user'").run();
    await db.prepare("INSERT INTO users (username, name, roles, pass, created_at, active) VALUES ('diag_tmp_user', 'Diag', 'barista', ?, ?, 1)").bind(await hashPassword(String(b.pw)), new Date().toISOString()).run();
    return { ok: true };
  }
  if (b.action === 'rmuser') {
    const u = await db.prepare("SELECT id FROM users WHERE username = 'diag_tmp_user'").first();
    if (u) { await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id).run(); await db.prepare('DELETE FROM users WHERE id = ?').bind(u.id).run(); }
    return { ok: true, removed: !!u };
  }
  const list = await env.DATA.list({ prefix: 'error:' });
  return { errors: await Promise.all(list.keys.slice(-20).map((k) => env.DATA.get(k.name, 'json'))) };
}
