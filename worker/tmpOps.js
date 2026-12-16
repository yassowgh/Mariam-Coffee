// TEMPORARY (removed after use): Essa's start date (13 Nov 2026), confirmed by the owner.
export async function tmpOps(request, env) {
  const db = env.DB;
  await db.prepare('ALTER TABLE users ADD COLUMN start_date TEXT').run().catch(() => {});
  await db.prepare("UPDATE users SET start_date = '2026-11-13' WHERE id = 4 AND username = 'essa'").run();
  return { essa: await db.prepare('SELECT id, name, start_date FROM users WHERE id = 4').first() };
}
