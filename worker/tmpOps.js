// TEMPORARY (removed after use): add "البسبوسة" to Eman Tayseer's match words on the live site.
export async function tmpOps(request, env) {
  const db = env.DB;
  const s = await db.prepare("SELECT id, name, match FROM suppliers WHERE code = 'APP-05' OR name LIKE 'Eman Tayseer%'").first();
  if (!s) return { error: 'Eman Tayseer not found' };
  const words = [...new Set([...(s.match || '').split(',').map((w) => w.trim()).filter(Boolean), 'البسبوسة'])].join(', ');
  await db.prepare('UPDATE suppliers SET match = ?, edited = 1, updated_at = ? WHERE id = ?').bind(words, new Date().toISOString(), s.id).run();
  return { id: s.id, name: s.name, match: words };
}
