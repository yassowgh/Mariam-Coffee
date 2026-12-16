// TEMPORARY (removed after use): Abrar paid per hour, 88.89 TL (owner's decision).
export async function tmpOps(request, env) {
  const db = env.DB;
  await db.prepare("UPDATE users SET pay_type = 'hourly', rate = 88.89 WHERE id = 3 AND username = 'abrar'").run();
  return { abrar: await db.prepare('SELECT id, name, pay_type, rate, monthly_salary FROM users WHERE id = 3').first() };
}
