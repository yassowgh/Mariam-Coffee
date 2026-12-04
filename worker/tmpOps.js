// TEMPORARY (removed after use): read the stock and fix units / merge duplicates on the live site.
import { mergeItem } from './inventory.js';
export async function tmpOps(request, env) {
  const db = env.DB;
  const b = await request.json().catch(() => ({}));
  const h = { fail: (st, m) => { throw new Error(m); }, audit: async () => {}, nowIso: () => new Date().toISOString() };
  const me = { id: (await db.prepare("SELECT id FROM users WHERE roles LIKE '%owner%' ORDER BY id LIMIT 1").first())?.id || null, name: 'Owner' };
  const out = [];
  for (const op of b.ops || []) {
    if (op.merge) out.push(await mergeItem(db, me, h, op.merge.from, op.merge.into, op.merge.factor));
    if (op.patch) {
      const p = op.patch, it = await db.prepare('SELECT * FROM inventory_items WHERE id = ?').bind(p.id).first();
      if (!it) throw new Error('No item ' + p.id);
      const now = h.nowIso();
      if (p.unit) await db.prepare('UPDATE inventory_items SET unit = ?, updated_at = ? WHERE id = ?').bind(p.unit, now, p.id).run();
      if (p.qty != null) {
        await db.prepare("INSERT INTO inventory_moves (item_id, at, kind, qty, before, after, note, user_id) VALUES (?, ?, 'adjust', ?, ?, ?, ?, ?)").bind(p.id, now, p.qty, it.qty, p.qty, p.note || 'Unit corrected', me.id).run();
        await db.prepare('UPDATE inventory_items SET qty = ?, updated_at = ? WHERE id = ?').bind(p.qty, now, p.id).run();
      }
      out.push({ id: p.id, unit: p.unit || it.unit, qty: p.qty ?? it.qty });
    }
  }
  const items = (await db.prepare('SELECT id, name, category, unit, qty, active, note, use_unit, pack_size, created_at FROM inventory_items WHERE active = 1 ORDER BY category, name').all()).results;
  const moves = (await db.prepare("SELECT m.item_id, i.name, m.at, m.kind, m.qty, m.before, m.after, m.note FROM inventory_moves m JOIN inventory_items i ON i.id = m.item_id WHERE m.at >= '2026-12-03' ORDER BY m.at").all()).results;
  const links = (await db.prepare('SELECT * FROM inventory_links').all().catch(() => ({ results: [] }))).results;
  const recipes = (await db.prepare('SELECT inv_item, COUNT(*) AS n FROM inventory_recipes GROUP BY inv_item').all()).results;
  return { out, items, moves, links, recipes };
}
