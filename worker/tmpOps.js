// TEMPORARY (removed after use): add November clock records from the staff WhatsApp group, where the system has none.
export async function tmpOps(request, env) {
  const db = env.DB;
  const b = await request.json().catch(() => ({}));
  if (b.action === 'insert') {
    const owner = await db.prepare("SELECT id FROM users WHERE (',' || roles || ',') LIKE '%,owner,%' ORDER BY id LIMIT 1").first();
    const now = new Date().toISOString();
    let n = 0, filled = 0;
    for (const r of b.records || []) {
      const clash = await db.prepare('SELECT id FROM attendance WHERE user_id = ? AND in_at < ? AND coalesce(out_at, in_at) > ?')
        .bind(r.user_id, r.out_at || new Date(Date.parse(r.in_at) + 9 * 3600e3).toISOString(), r.in_at).first();
      if (clash && !r.force) {
        // the system has the shift but no clock-out: the chat's clock-out fills it (marked)
        const open = await db.prepare('SELECT id, note FROM attendance WHERE id = ? AND out_at IS NULL').bind(clash.id).first();
        if (open && r.out_at) {
          await db.prepare('UPDATE attendance SET out_at = ?, note = ?, edited_by = ?, edited_at = ? WHERE id = ?')
            .bind(r.out_at, ('Added by hand from the WhatsApp group: clock-out' + (open.note ? ' · ' + open.note : '')).slice(0, 200), owner?.id || null, now, open.id).run();
          filled++;
        }
        continue;
      }
      await db.prepare('INSERT INTO attendance (user_id, in_at, out_at, note, edited_by, edited_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(r.user_id, r.in_at, r.out_at || null, String(r.note).slice(0, 200), owner?.id || null, now).run();
      n++;
    }
    return { inserted: n, filled };
  }
  if (b.action === 'undo') {
    const f = await db.prepare("UPDATE attendance SET out_at = NULL WHERE note LIKE 'Added by hand from the WhatsApp group: clock-out%'").run();
    const r = await db.prepare("DELETE FROM attendance WHERE note LIKE 'Added by hand from the WhatsApp group (%'").run();
    return { deleted: r.meta.changes, outsCleared: f.meta.changes };
  }
  const users = (await db.prepare('SELECT id, name, username, roles, active FROM users ORDER BY id').all()).results;
  const att = (await db.prepare("SELECT id, user_id, in_at, out_at, note, edited_by FROM attendance WHERE in_at >= '2026-10-31T21:00' AND in_at < '2026-12-01T03:00' ORDER BY user_id, in_at").all()).results;
  return { users, att };
}
