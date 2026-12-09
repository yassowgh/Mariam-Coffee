// TEMPORARY (removed after use): why signing in fails — try the same writes as sign-in, report the database size.
export async function tmpOps(request, env) {
  const db = env.DB;
  const out = {};
  try {
    const r = await db.batch([
      db.prepare('DELETE FROM sessions WHERE expires < ?').bind(Date.now()),
      db.prepare('INSERT INTO sessions (token, user_id, expires) VALUES (?, ?, ?)').bind('diag-' + Date.now(), 0, Date.now() + 60000),
    ]);
    out.write = 'ok'; out.meta = r.map((x) => x.meta);
    await db.prepare("DELETE FROM sessions WHERE token LIKE 'diag-%'").run();
  } catch (e) { out.write = 'failed'; out.error = String(e.message || e); out.cause = String(e.cause?.message || ''); }
  try { out.sessions = (await db.prepare('SELECT COUNT(*) AS n FROM sessions').first()).n; } catch (e) { out.sessionsErr = e.message; }
  try { out.cols = (await db.prepare("SELECT name FROM pragma_table_info('sessions')").all()).results.map((c) => c.name); } catch (e) { out.colsErr = e.message; }
  try { const u = await db.prepare("SELECT id, username, active, roles, length(pass) AS pl FROM users WHERE username = 'owner'").first(); out.owner = u; } catch (e) { out.ownerErr = e.message; }
  return out;
}
