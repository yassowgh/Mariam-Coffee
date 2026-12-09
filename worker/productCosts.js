// Stock → Product costs: the gross cost of each menu item from its recipe and the latest purchase prices, plus the
// owner's assumptions (packaging per item, waste %, and, for the full cost, labour and overheads per item sold).
//   ingredient price per stock unit = the latest of: an invoice line linked to the stock item (total ÷ qty ÷ units per
//   invoice unit), or a price typed on this page. Recipes are in Stock → Stock → Recipes.
//   GET  /api/product-costs               products, recipes, prices, assumptions, salary estimate and sales of the basis month
//   PUT  /api/product-costs/settings      { waste, packaging: { pos_item: TL }, packCat: { cat: TL }, basis: 'last' | 'current' }
//   PUT  /api/product-costs/price         { inv_item, price }  (price per stock unit; empty price removes it)
//   GET  /api/salary-estimate?months=6    the estimated salary cost per month (Money → Reports & P&L)
import { ITEMS as MENU_ITEMS, EXTRAS as MENU_EXTRAS } from '../site/src/menu.js';
import { nameKey } from './invoiceStock.js';
import { salaryEstimate } from './salaryEstimate.js';

export const PRODUCT_COST_ROUTES = ['product-costs', 'salary-estimate', 'product-groups'];
const DEFAULTS = { waste: 0, packaging: {}, packCat: {}, prices: {}, basis: 'last' };
const addMonths = (m, n) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo - 1 + n, 1)).toISOString().slice(0, 7); };

/** The latest price per stock unit of each stock item: { inv_item: { price, date, source, detail } }. */
async function latestPrices(db, typed) {
  const links = new Map((await db.prepare('SELECT name_key, inv_item, factor FROM inventory_links WHERE inv_item IS NOT NULL').all().catch(() => ({ results: [] }))).results.map((l) => [l.name_key, l]));
  const lines = (await db.prepare(`SELECT l.item, l.desc_orig, l.qty, l.unit, l.unit_price, l.total, i.date, i.supplier FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id
    JOIN expenses e ON e.id = i.expense_id WHERE e.deleted = 0 ORDER BY i.date`).all().catch(() => ({ results: [] }))).results;
  const out = {};
  for (const l of lines) {
    const link = links.get(nameKey(l.item || l.desc_orig)) || links.get(nameKey(l.desc_orig));
    if (!link) continue;
    const qty = l.qty > 0 ? l.qty : 1, f = link.factor > 0 ? link.factor : 1;
    const total = l.total > 0 ? l.total : (l.unit_price || 0) * qty;
    if (!(total > 0)) continue;
    const cur = out[link.inv_item];
    if (!cur || (l.date || '') >= (cur.date || '')) out[link.inv_item] = { price: total / (qty * f), date: l.date, source: 'invoice', detail: `${l.supplier || 'invoice'}: ${l.item} ${qty} ${l.unit || ''} = ${Math.round(total * 100) / 100} TL` };
  }
  for (const [id, p] of Object.entries(typed || {})) {
    const cur = out[id];
    if (p?.price > 0 && (!cur || (p.date || '') >= (cur.date || ''))) out[id] = { price: p.price, date: p.date, source: 'typed', detail: `typed by ${p.by || 'staff'}` };
  }
  return out;
}

export async function handleProductCosts({ head, sub, request, env, me, h }) {
  const db = env.DB;
  h.need(me, 'manager', 'accountant');
  const m = request.method;
  // the product groups of the sales reports: { groups: [names], map: { itemNo: group } } (only what people changed)
  if (head === 'product-groups') {
    const cur = (await h.getSetting(db, 'productGroups')) || { groups: null, map: {} };
    if (m === 'GET') return h.json(cur);
    if (m !== 'PUT') h.fail(405, 'Not allowed.');
    const b = await h.body(request);
    const groups = Array.isArray(b.groups) ? [...new Set(b.groups.map((g) => h.str(g, 40)).filter(Boolean))].slice(0, 40) : cur.groups;
    const map = { ...(cur.map || {}) };
    for (const [k, v] of Object.entries(b.map || {})) { if (!/^\d+$/.test(k)) continue; if (v) map[k] = h.str(v, 40); else delete map[k]; }
    // a renamed group moves its items with it
    // and the products grouped automatically follow the new name too (aliases: automatic name → name used)
    const aliases = { ...(cur.aliases || {}) };
    for (const [from, to0] of Object.entries(b.rename || {})) {
      const to = h.str(to0, 40);
      if (!to || to === from) continue;
      for (const k of Object.keys(map)) if (map[k] === from) map[k] = to;
      for (const a of Object.keys(aliases)) if (aliases[a] === from) aliases[a] = to;
      if (!Object.values(aliases).includes(to)) aliases[from] = to;
    }
    await h.setSetting(db, 'productGroups', { groups, map, aliases });
    await h.audit(db, me, 'productgroups.save', { groups: groups?.length, changed: Object.keys(b.map || {}).length });
    return h.json({ ok: true, groups, map, aliases });
  }
  if (head === 'salary-estimate') {
    h.need(me, 'accountant');
    const n = Math.min(24, Math.max(1, Number(new URL(request.url).searchParams.get('months')) || 6));
    const cur = h.localParts().month;
    const out = [];
    for (let i = n - 1; i >= 0; i--) out.push(await salaryEstimate(db, h, addMonths(cur, -i)));
    return h.json({ months: out.map(({ people, ...x }) => x) });
  }
  const cfg = { ...DEFAULTS, ...((await h.getSetting(db, 'productCostSettings')) || {}) };
  if (sub === 'settings' && m === 'PUT') {
    const b = await h.body(request);
    const clean = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [String(k).slice(0, 60), Number(v)]).filter(([, v]) => Number.isFinite(v) && v >= 0));
    const next = { ...cfg };
    if ('waste' in b) next.waste = Math.min(100, Math.max(0, Number(b.waste) || 0));
    if (b.packaging) next.packaging = clean(b.packaging);
    if (b.packCat) next.packCat = clean(b.packCat);
    if (['last', 'current'].includes(b.basis)) next.basis = b.basis;
    await h.setSetting(db, 'productCostSettings', next);
    await h.audit(db, me, 'productcosts.settings', { waste: next.waste, basis: next.basis });
    return h.json({ ok: true });
  }
  if (sub === 'price' && m === 'PUT') {
    const b = await h.body(request);
    const id = Number(b.inv_item);
    if (!(id > 0)) h.fail(400, 'Choose the stock item.');
    const prices = { ...(cfg.prices || {}) };
    if (b.price === '' || b.price == null) delete prices[id];
    else { const p = Number(b.price); if (!(p > 0)) h.fail(400, 'Type the price per stock unit.'); prices[id] = { price: p, date: h.localParts().date, by: me.name }; }
    await h.setSetting(db, 'productCostSettings', { ...cfg, prices });
    await h.audit(db, me, 'productcosts.price', { inv_item: id, price: b.price });
    return h.json({ ok: true });
  }
  if (m !== 'GET') h.fail(405, 'Not allowed.');
  const cur = h.localParts().month;
  const basis = cfg.basis === 'current' ? cur : addMonths(cur, -1);
  const items = (await db.prepare('SELECT id, name, unit, use_unit, pack_size, category, active FROM inventory_items').all()).results;
  const recipes = (await db.prepare('SELECT pos_item, inv_item, qty FROM inventory_recipes').all().catch(() => ({ results: [] }))).results;
  const sold = (await db.prepare('SELECT pos_item, SUM(qty) AS qty, MAX(name) AS name FROM inventory_sales WHERE day >= ? AND day < ? GROUP BY pos_item')
    .bind(basis + '-01', addMonths(basis, 1) + '-01').all().catch(() => ({ results: [] }))).results;
  const live = env.DATA ? await env.DATA.get('menu-prices-v2', 'json').catch(() => null) : null;
  const priceOf = (id, fallback) => { const p = live?.prices?.[id]; const v = typeof p === 'object' ? p?.p : p; return Number(v) > 0 ? Number(v) : fallback ?? null; };
  const menu = [...MENU_ITEMS, ...MENU_EXTRAS].filter((x) => /^\d+$/.test(String(x.id))).map((x) => ({ pos_item: Number(x.id), name: x.name[0], cat: x.cat || 'extras', price: priceOf(x.id, x.p) }));
  const known = new Set(menu.map((x) => x.pos_item));
  for (const x of sold) if (!known.has(x.pos_item)) menu.push({ pos_item: x.pos_item, name: x.name || `Till item ${x.pos_item}`, cat: 'other', price: priceOf(x.pos_item, null) });
  const soldMap = new Map(sold.map((x) => [x.pos_item, x.qty]));
  const salary = await salaryEstimate(db, h, basis);
  return h.json({
    basis, settings: { waste: cfg.waste, packaging: cfg.packaging, packCat: cfg.packCat, basis: cfg.basis },
    items, prices: await latestPrices(db, cfg.prices),
    products: menu.map((x) => ({ ...x, sold: soldMap.get(x.pos_item) || 0, lines: recipes.filter((r) => r.pos_item === x.pos_item) })),
    soldTotal: sold.reduce((t, x) => t + (x.qty || 0), 0),
    salary: { estimate: salary.estimate, recorded: salary.recorded, closed: salary.closed },
  });
}
