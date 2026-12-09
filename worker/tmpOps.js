// TEMPORARY (removed after use): sync the suppliers and link the "to pay" categories on the live site.
import { importSuppliers } from './suppliers.js';
import { syncToPay } from './toPay.js';
import { fold } from './expenseSheet.js';
export async function tmpOps(request, env) {
  const db = env.DB;
  const b = await request.json().catch(() => ({}));
  const { jobHelpers } = await import('./staff.js');
  const h = await jobHelpers(env);
  const owner = await db.prepare("SELECT id, name FROM users WHERE (',' || roles || ',') LIKE '%,owner,%' ORDER BY id LIMIT 1").first();
  const me = { ...owner, roles: ['owner'] };
  const out = {};
  if (b.action === 'suppliers') out.suppliers = await importSuppliers(env, h, me);
  if (b.action === 'recheck') {
    await db.prepare("DELETE FROM topay_rows WHERE row_no = ? AND status = 'done' AND expense_id = ?").bind(Number(b.row), Number(b.expense)).run();
    out.topay = await syncToPay(env, h);
  }
  if (b.action === 'link') {
    const cfg = (await h.getSetting(db, 'expenseSheet')) || {};
    cfg.catMap = { ...(cfg.catMap || {}) };
    for (const [label, id] of Object.entries(b.catMap || {})) cfg.catMap[fold(label)] = Number(id);
    await h.setSetting(db, 'expenseSheet', cfg);
    await db.prepare("UPDATE topay_rows SET status = 'unmapped' WHERE status = 'unmapped'").run().catch(() => {});
    out.topay = await syncToPay(env, h);
  }
  out.categories = (await db.prepare('SELECT id, name FROM categories WHERE active = 1 ORDER BY name').all()).results;
  out.topayRows = (await db.prepare("SELECT row_no, status, category, description, amount, detail FROM topay_rows ORDER BY row_no").all().catch(() => ({ results: [] }))).results;
  out.suppliersNow = (await db.prepare('SELECT id, code, name, match FROM suppliers').all().catch(() => ({ results: [] }))).results;
  return out;
}
