// Money → Suppliers: the payments written in each supplier's tab of the spreadsheet become paid costs in Accounting.
//   ledger tabs (CREPELLO, BMD, RUELLE, السينابون، القهوة): rows "PAY-01 | date | دفعة سداد | … | debit | paid | balance | method | status | notes"
//   order tabs (البسبوسة، MARO): numbered rows with an amount in the "المدفوعات" column (دفعة حساب)
//   the Redbull tab: the payments in its summary ("الدفعة الأولى بتاريخ …" and the next one)
// Each payment is first looked for among the costs already here (same amount ±1 TL, within 7 days; a payment with no date:
// any date, the supplier's costs first): found → linked to the supplier (nothing added). A cost deleted earlier for the same
// payment is brought back (with its documents). Otherwise a paid cost is made (import_ref "supplierpay:<key>").
// A payment in USD only waits for its TL amount. A tab that is an exact copy of another one is skipped.
// Undo (owner): costs made here are deleted, costs brought back are deleted again, links made here are removed.
import { DEFAULT_SHEET, accFor, catalog, fold, money, sha } from './expenseSheet.js';

export const SUPPLIER_PAY_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS supplier_payments (key TEXT PRIMARY KEY, supplier_id INTEGER, tab TEXT, ref TEXT, date TEXT, amount REAL, usd REAL,
    method TEXT, note TEXT, status TEXT NOT NULL, expense_id INTEGER, detail TEXT, seen_at TEXT, changed_at TEXT)`,
];

const dateOf = (v) => { const t = String(v || '').trim(); let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return m[0]; m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/); return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null; };
const isUsd = (v) => /\$|usd|دولار/i.test(String(v || ''));

/** The payments of one supplier tab (cells already trimmed). */
export function tabPayments(csv) {
  const out = [];
  csv.forEach((r, i) => {
    const t = r.findIndex((c) => /^دفعة سداد$/.test(c));
    if (t >= 0) {
      // ledger: ref, date, type, invoice, description, debit, paid, balance, method, status, notes
      const amount = money(r[t + 4]);
      if (!(amount > 0)) return;
      out.push({ row: i + 1, ref: /^PAY-\d+/.test(r[t - 2] || '') ? r[t - 2] : `row ${i + 1}`, date: dateOf(r[t - 1]), amount: isUsd(r[t + 4]) ? null : amount, usd: isUsd(r[t + 4]) ? amount : null,
        method: r[t + 6] || '', note: [r[t + 2], r[t + 7], r[t + 8]].filter(Boolean).join(' · ') });
      return;
    }
    // order tabs: a numbered row with an amount in the payments column (between "حالة الاستلام" and "ملاحظات")
    if (/^\d+$/.test(r[0] || '') && money(r[9]) > 0 && !(money(r[7]) > 0)) {
      out.push({ row: i + 1, ref: `row ${i + 1}`, date: dateOf(r[1]), amount: money(r[9]), usd: null, method: r[10] || '', note: [r[3], r[8], r[10]].filter(Boolean).join(' · ') });
    }
  });
  // summary payments ("الدفعة الأولى بتاريخ 10/08/2026" and the amounts after it, before the total paid)
  const hi = csv.findIndex((r) => r.some((c) => /^الدفعة/.test(c)));
  if (hi >= 0 && csv[hi + 1]) {
    const head = csv[hi], vals = csv[hi + 1];
    const first = head.findIndex((c) => /^الدفعة/.test(c));
    const total = money(vals[head.findIndex((c) => /إجمالي/.test(c))]);
    for (let k = first; k < vals.length; k++) {
      const a = money(vals[k]);
      if (!(a > 0) || !/^الدفعة/.test(head[k] || '')) continue; // only the cells headed "الدفعة …" (not the total paid)
      if (total && Math.abs(a - total) <= 0.01) break; // the total paid
      const dm = String(head[k] || '').match(/(\d{1,2}[/.-]\d{1,2}[/.-]\d{4})/);
      out.push({ row: hi + 2, ref: head[k] || `payment ${out.length + 1}`, date: dm ? dateOf(dm[1]) : null, amount: a, usd: null, method: '', note: head[k] || '' });
    }
  }
  return out;
}

/** The account a payment came from, as the tab writes it ("كاش من الدرج", "من اسراء", "تحويل بنكي - EMA GRUP"). */
function accountOf(cfg, accs, text) {
  const t = fold(text);
  const byName = (re) => accs.find((a) => re.test(fold(a.name)))?.id || null;
  if (/كاش|cash|نقد|nakit|الدرج/.test(t)) return accs.find((a) => a.type === 'cash' && /try|tl|cash/i.test(a.name))?.id || accs.find((a) => a.type === 'cash')?.id || null;
  if (/اسراء|إسراء|isra/.test(t)) return byName(/isra/);
  if (/ema/.test(t)) return byName(/^ema/);
  return accFor(cfg, accs, text);
}

/** Read every supplier tab and bring its payments into Accounting. */
export async function syncSupplierPayments(env, h, me, { tabs, tabCsv, supplierOf }) {
  const db = env.DB;
  await db.batch(SUPPLIER_PAY_SCHEMA.map((q) => db.prepare(q)));
  const cfg = { ...DEFAULT_SHEET, ...((await h.getSetting(db, 'expenseSheet')) || {}) };
  const { cats, accs } = await catalog(db);
  const known = new Map((await db.prepare('SELECT * FROM supplier_payments').all()).results.map((r) => [r.key, r]));
  const used = new Set([...known.values()].filter((k) => k.expense_id && ['created', 'linked', 'restored'].includes(k.status)).map((k) => k.expense_id));
  const owner = await db.prepare("SELECT id FROM users WHERE (',' || roles || ',') LIKE '%,owner,%' ORDER BY id LIMIT 1").first();
  const now = h.nowIso();
  const res = { payments: 0, linked: 0, restored: 0, created: 0, waiting: 0, skippedTabs: [] };
  // tabs whose amounts are in US dollars even when written with ₺ (the owner's word: the coffee supplier)
  const usdTabs = ((await h.getSetting(db, 'supplierPayments')) || {}).usdTabs || ['مورد القهوة'];
  const seenCsv = new Map();
  for (const t of tabs) {
    const csv = await tabCsv(t.gid);
    const body = JSON.stringify(csv);
    if (seenCsv.has(body)) { res.skippedTabs.push(`${t.name} (a copy of ${seenCsv.get(body)})`); continue; }
    seenCsv.set(body, t.name);
    const s = supplierOf(t, csv);
    if (!s) continue;
    // the category this supplier's costs usually have
    const ws = String(s.match || '').split(',').map((w) => fold(w)).filter((w) => w.length >= 3);
    const usual = (await db.prepare(`SELECT category_id, COUNT(*) AS n FROM expenses WHERE supplier_id = ? ${ws.map(() => 'OR lower(name || \' \' || coalesce(payee, \'\')) LIKE ?').join(' ')}
      GROUP BY category_id ORDER BY n DESC LIMIT 1`).bind(s.id, ...ws.map((w) => `%${w}%`)).first())?.category_id || null;
    const seenKeys = new Map();
    const inUsd = usdTabs.some((x) => fold(t.name).includes(fold(x)));
    for (const p0 of tabPayments(csv)) {
      const p = inUsd && p0.amount ? { ...p0, usd: p0.amount, amount: null } : p0;
      res.payments++;
      const base = await sha(JSON.stringify(['supplierpay', t.name, p.ref, p.date, p.amount, p.usd, p.method]));
      const n = (seenKeys.get(base) || 0) + 1; seenKeys.set(base, n);
      const key = `${base}#${n}`;
      const k = known.get(key);
      if (k && ['created', 'linked', 'restored', 'ignored'].includes(k.status)) { await db.prepare('UPDATE supplier_payments SET seen_at = ? WHERE key = ?').bind(now, key).run(); continue; }
      const save = (status, expense_id, detail) => db.prepare(`INSERT INTO supplier_payments (key, supplier_id, tab, ref, date, amount, usd, method, note, status, expense_id, detail, seen_at, changed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET status = excluded.status, expense_id = excluded.expense_id, detail = excluded.detail, seen_at = excluded.seen_at, changed_at = excluded.changed_at`)
        .bind(key, s.id, t.name, p.ref, p.date, p.amount, p.usd, p.method, p.note.slice(0, 500), status, expense_id, detail, now, now).run();
      if (!(p.amount > 0)) { await save('waiting', null, p.usd ? `Only a USD amount ($${p.usd}): write the TL amount in the tab.` : 'No amount.'); res.waiting++; continue; }
      // already here? (the supplier's own costs first, then the closest date)
      const near = (deleted) => db.prepare(`SELECT e.id, e.name, e.date, e.supplier_id, e.import_ref,
          CASE WHEN e.supplier_id = ? ${ws.map(() => "OR lower(e.name || ' ' || coalesce(e.payee, '')) LIKE ?").join(' ')} THEN 0 ELSE 1 END AS other,
          abs(julianday(coalesce(NULLIF(e.paid_date, ''), NULLIF(e.date, ''))) - julianday(?)) AS days
        FROM expenses e WHERE e.deleted = ? AND abs(e.amount - ?) <= 1 AND coalesce(e.currency, 'TRY') = 'TRY' ${deleted ? "AND e.import_ref LIKE 'sheet:%'" : ''}
        ORDER BY other, days`).bind(s.id, ...ws.map((w) => `%${w}%`), p.date || '2000-01-01', deleted ? 1 : 0, p.amount).all()
        .then((r) => r.results.filter((e) => !used.has(e.id) && (p.date ? e.days != null && e.days <= 7 : e.other === 0)));
      const live = await near(false);
      if (live.length) {
        const e = live[0];
        if (!e.supplier_id) await db.prepare('UPDATE expenses SET supplier_id = ?, updated_at = ? WHERE id = ?').bind(s.id, now, e.id).run();
        used.add(e.id);
        await save('linked', e.id, `${e.supplier_id ? 'Already recorded' : 'Already recorded, now linked to the supplier'}: #${e.id} “${e.name}” (${e.date || 'no date'}).${e.supplier_id ? '' : ' [set supplier]'}`);
        res.linked++; continue;
      }
      const gone = await near(true);
      if (gone.length) {
        const e = gone[0];
        await db.prepare('UPDATE expenses SET deleted = 0, supplier_id = coalesce(supplier_id, ?), updated_at = ? WHERE id = ?').bind(s.id, now, e.id).run();
        used.add(e.id);
        await save('restored', e.id, `Its cost #${e.id} “${e.name}” had been deleted (its row left the expenses sheet): brought back.`);
        res.restored++; continue;
      }
      const cat = usual;
      if (!cat) { await save('waiting', null, `No category: link one cost of ${s.name} to a category first.`); res.waiting++; continue; }
      const acc = accountOf(cfg, accs, `${p.method} ${p.note}`);
      const ins = await db.prepare(`INSERT INTO expenses (name, category_id, amount, date, status, paid_date, account_id, payee, reason, kind, import_ref, created_at, user_id, currency, supplier_id)
        VALUES (?, ?, ?, ?, 'paid', ?, ?, ?, ?, 'regular', ?, ?, ?, 'TRY', ?)`)
        .bind(`${s.name}: payment ${p.ref}`.slice(0, 160), cat, p.amount, p.date || '', p.date || null, acc, s.name.slice(0, 120),
          [`Supplier tab “${t.name}” ${p.ref}`, p.method, p.note].filter(Boolean).join(' · ').slice(0, 500), 'supplierpay:' + key, now, owner?.id || 0, s.id).run();
      used.add(ins.meta.last_row_id);
      await save('created', ins.meta.last_row_id, null);
      res.created++;
    }
  }
  await h.setSetting(db, 'supplierPaymentsStatus', { at: now, ok: true, ...res });
  return res;
}

/** Undo everything the payment sync did. */
export async function undoSupplierPayments(db, now) {
  await db.batch(SUPPLIER_PAY_SCHEMA.map((q) => db.prepare(q)));
  const rows = (await db.prepare('SELECT * FROM supplier_payments').all()).results;
  let created = 0, restored = 0, linked = 0;
  for (const r of rows) {
    if (!r.expense_id) continue;
    if (r.status === 'created') { await db.prepare("UPDATE expenses SET deleted = 1, updated_at = ? WHERE id = ? AND import_ref LIKE 'supplierpay:%'").bind(now, r.expense_id).run(); created++; }
    else if (r.status === 'restored') { await db.prepare('UPDATE expenses SET deleted = 1, updated_at = ? WHERE id = ?').bind(now, r.expense_id).run(); restored++; }
    else if (r.status === 'linked' && /\[set supplier\]/.test(r.detail || '')) { await db.prepare('UPDATE expenses SET supplier_id = NULL WHERE id = ?').bind(r.expense_id).run(); linked++; }
  }
  await db.prepare('DELETE FROM supplier_payments').run();
  return { created, restored, linked };
}
