// TEMPORARY (removed after use): run the stock snapshot, consumables clean-up and the Drive reading on the live site.
import { runDriveImport } from './driveInvoices.js';
import { syncSheet } from './expenseSheet.js';
import { jobHelpers } from './staff.js';

const CONSUMABLE = /(clean|deterjan|detergent|temizl|bula[sş][iı]k|çama[sş][iı]r|sabun|soap|bleach|çama|chlor|klor|sponge|sünger|glove|eldiven|napkin|pe[çc]ete|tissue|kağıt havlu|paper towel|cup|bardak|lid|kapak|straw|pipet|bag|po[sş]et|torba|foil|folyo|stre[çc]|wrap|ambalaj|packag|box|kutu|takeaway|karton|غطاء|اغطية|أكواب|كاسات|تنظيف|منظف|اكياس|أكياس)/i;
const FOOD = /(milk|süt|cake|cookie|chocolate|çikolata|croissant|bread|tea|çay|coffee|kahve|syrup|sauce|purée|water|soda|red ?bull|juice|lemon|mint|honey|sugar|salt|cheese|ice cream)/i;

export async function tmpOps(request, env) {
  const db = env.DB;
  const h = await jobHelpers(env);
  const b = await request.json().catch(() => ({}));
  const items = async () => (await db.prepare('SELECT id, name, category, unit, qty, active FROM inventory_items ORDER BY category, name').all()).results;
  if (b.action === 'status') {
    const all = await items();
    const drive = (await db.prepare('SELECT status, COUNT(*) n FROM drive_files GROUP BY status').all().catch(() => ({ results: [] }))).results;
    return { drive: await h.getSetting(db, 'driveConfig').then((c) => c && { mode: c.mode, folderId: c.folderId }), driveStatus: await h.getSetting(db, 'driveStatus'), files: drive,
      sheet: await h.getSetting(db, 'expenseSheetStatus'), snapshot: !!(await h.getSetting(db, 'inventorySnapshot')), items: all.length, active: all.filter((x) => x.active).length,
      consumables: all.filter((x) => x.active && CONSUMABLE.test(`${x.name} ${x.category}`) && !FOOD.test(x.name)).map((x) => `${x.id} ${x.name} [${x.category}] ${x.qty} ${x.unit}`) };
  }
  if (b.action === 'snapshot') {
    const have = await h.getSetting(db, 'inventorySnapshot');
    if (have && !b.force) return { kept: true, at: have.at, n: have.items.length };
    const snap = { at: new Date().toISOString(), note: 'Starting stock before the Drive invoices were added (owner’s request)', items: (await items()).filter((x) => x.active) };
    await h.setSetting(db, 'inventorySnapshot', snap);
    return { saved: true, at: snap.at, n: snap.items.length };
  }
  if (b.action === 'consumables') {
    const ids = (b.ids || []).map(Number).filter(Boolean);
    if (!ids.length) return { error: 'no ids' };
    const q = ids.map(() => '?').join(',');
    await db.prepare(`UPDATE inventory_items SET active = 0, note = coalesce(note, '') || ' · hidden: consumable (not tracked)' WHERE id IN (${q})`).bind(...ids).run();
    await db.prepare(`UPDATE inventory_links SET inv_item = NULL, factor = NULL WHERE inv_item IN (${q})`).bind(...ids).run().catch(() => {});
    return { hidden: ids.length };
  }
  if (b.action === 'connect') {
    const cur = await h.getSetting(db, 'driveConfig');
    if (cur?.folderId) return { already: cur.mode, folderId: cur.folderId };
    await h.setSetting(db, 'driveConfig', { mode: 'public', folderId: b.folderId });
    return { connected: b.folderId };
  }
  if (b.action === 'sheet') return await syncSheet(env, h);
  if (b.action === 'run') return await runDriveImport(env);
  if (b.action === 'rerun') {
    // files read before the stock step existed: read again (stock is only added once per invoice line set)
    const ids = (b.ids || []);
    for (const id of ids) await db.prepare("UPDATE drive_files SET status = 'error', tries = 0, modified = 'again' WHERE file_id = ?").bind(id).run();
    return { queued: ids.length };
  }
  if (b.action === 'rows') return { rows: (await db.prepare("SELECT row_no, date, category, description, method, amount, status, detail FROM sheet_rows WHERE status NOT IN ('imported', 'linked') ORDER BY row_no").all()).results,
    cats: (await db.prepare('SELECT id, name FROM categories WHERE active = 1 ORDER BY name').all()).results.map((c) => `${c.id} ${c.name}`), accs: (await db.prepare('SELECT id, name FROM money_accounts WHERE active = 1').all()).results.map((a) => `${a.id} ${a.name}`), cfg: await h.getSetting(db, 'expenseSheet') };
  if (b.action === 'try') {
    const { publicDoc, listPublic } = await import('./driveInvoices.js');
    const { readInvoiceDoc } = await import('./invoices.js');
    const f = (await listPublic(b.folderId)).find((x) => x.name === b.name);
    if (!f) return { error: 'file not found' };
    const doc = await publicDoc(env, f);
    const info = { images: doc?.images?.map((u) => u.length), text: doc?.text?.length };
    try { const r = await readInvoiceDoc(env, db, { images: doc.images, text: doc.text, strict: true }); return { info, by: r.by, invoice: r.invoice }; }
    catch (e) { return { info, error: e.message, tried: e.tried }; }
  }
  if (b.action === 'undo') {
    // a document attached to the wrong costs: take the invoice off them and its goods out of the stock, then read it again
    const d = await db.prepare('SELECT * FROM drive_files WHERE file_id = ?').bind(b.file_id).first();
    if (!d) return { error: 'not found' };
    const out = { invoice: d.invoice_id, moves: [] };
    if (d.invoice_id) {
      const inv = await db.prepare('SELECT * FROM invoices WHERE id = ?').bind(d.invoice_id).first();
      if (inv) {
        const label = `Invoice ${inv.supplier || 'supplier'}${inv.invoice_no ? ' #' + inv.invoice_no : ''}:`;
        const moves = (await db.prepare("SELECT m.*, i.qty AS item_qty, i.name FROM inventory_moves m JOIN inventory_items i ON i.id = m.item_id WHERE m.kind = 'purchase' AND substr(m.note, 1, length(?)) = ?").bind(label, label).all()).results;
        for (const m of moves) {
          await db.prepare('UPDATE inventory_items SET qty = MAX(0, qty - ?) WHERE id = ?').bind(m.qty, m.item_id).run();
          await db.prepare('DELETE FROM inventory_moves WHERE id = ?').bind(m.id).run();
          out.moves.push(`${m.name} -${m.qty}`);
        }
        await db.prepare('DELETE FROM invoice_lines WHERE invoice_id = ?').bind(inv.id).run();
        await db.prepare('DELETE FROM invoices WHERE id = ?').bind(inv.id).run();
      }
    }
    await db.prepare('DELETE FROM doc_links WHERE file_id = ?').bind(d.file_id).run();
    await db.prepare("UPDATE drive_files SET status = 'error', tries = 0, modified = 'again', invoice_id = NULL, expense_id = NULL, stock = NULL, stock_done = NULL WHERE file_id = ?").bind(d.file_id).run();
    return out;
  }
  if (b.action === 'files') return (await db.prepare('SELECT file_id, folder, name, status, supplier, total, invoice_date, expense_id, invoice_id, substr(detail, 1, 220) detail, stock FROM drive_files ORDER BY folder, name').all()).results;
  if (b.action === 'report') {
    const snap = await h.getSetting(db, 'inventorySnapshot');
    const now = new Map((await items()).map((x) => [x.id, x]));
    const before = new Map((snap?.items || []).map((x) => [x.id, x]));
    const rows = [...now.values()].filter((x) => x.active).map((x) => ({ id: x.id, name: x.name, unit: x.unit, before: before.get(x.id)?.qty ?? null, after: x.qty, new: !before.has(x.id) }))
      .filter((x) => x.new || Math.abs((x.before ?? 0) - x.after) > 1e-9);
    const moves = (await db.prepare("SELECT i.name, m.qty, i.unit, m.note, m.at FROM inventory_moves m JOIN inventory_items i ON i.id = m.item_id WHERE m.kind = 'purchase' AND m.at >= ? ORDER BY m.at").bind(snap?.at || '2100').all()).results;
    return { snapshotAt: snap?.at, changed: rows, purchases: moves };
  }
  return { error: 'unknown action' };
}
