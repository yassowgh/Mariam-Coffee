// Money → To pay. The sheet tab "المطلوب دفعها الفترة القادمة" (same spreadsheet as the expenses sheet) lists the bills to pay soon.
// Every hour (and with "Sync now") each row becomes a bill here (a cost "to be paid"):
//   bill        a bill was made for the row (due on the row's date, or the day it was first seen)
//   done        the row says DONE when first seen: nothing made (already paid)
//   paid        the row turned DONE, or left the sheet: its bill is marked paid
//   incomplete  no TL amount (empty or only $): shown in "To fix" until the sheet row is completed
//   unmapped    its category is not linked to a category here (Money → Costs & invoices → Expenses sheet check)
//   ignored     someone marked it "not a bill" in To fix
// When the expenses sheet later lists the payment (same amount within 45 days), it is linked to the bill, not a second cost.
// Everything made here is marked import_ref 'topay:<key>', so "Undo the import" removes it again.
import { DEFAULT_SHEET, accFor, catFor, catalog, fold, headerIndex, money, sheetDate, sheetColumns, cellsOf, parseCsv, sha } from './expenseSheet.js';

export const TOPAY_ROUTES = ['topay'];
export const TOPAY_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS topay_rows (key TEXT PRIMARY KEY, row_no INTEGER, date TEXT, category TEXT, description TEXT, method TEXT,
    amount REAL, usd REAL, notes TEXT, status TEXT NOT NULL, expense_id INTEGER, detail TEXT, seen_at TEXT, changed_at TEXT)`,
];
const DEFAULT = { id: DEFAULT_SHEET.id, tab: 'المطلوب دفعها الفترة القادمة', enabled: true };
const isDone = (notes) => /\bdone\b|تم الدفع|مدفوع/i.test(notes || '');

async function readRows(cfg) {
  const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(cfg.id)}/gviz/tq?tqx=out:csv&headers=0&sheet=${encodeURIComponent(cfg.tab)}`;
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (MariamCoffee to-pay)' } });
  const text = await res.text();
  if (!res.ok || /^\s*<!doctype html|<html/i.test(text)) throw new Error('The “to pay” tab could not be read: check the sheet is shared “anyone with the link can view” and the tab name.');
  const out = [], seen = new Map();
  const csv = parseCsv(text), hi = headerIndex(csv), cols = sheetColumns(csv[hi]);
  csv.forEach((r, i) => {
    if (i <= hi) return; // the title and header rows
    const { d, no, cat, desc, method, tl, usd, notes, extra } = cellsOf(r, cols);
    if (/الإجمالي|total/i.test(d) || (!cat && !desc && !tl && !usd)) return;
    out.push({ row_no: i + 1, rawDate: d, date: sheetDate(d).date, invoice_no: no, category: cat, description: desc, method, amount: money(tl), usd: money(usd), notes, extra });
  });
  for (const r of out) {
    // the key leaves out the notes: a row that turns DONE is the same bill
    const base = await sha(JSON.stringify(['topay', r.rawDate, r.category, r.description, r.method, r.amount, r.usd]));
    const n = (seen.get(base) || 0) + 1; seen.set(base, n);
    r.key = `${base}#${n}`;
  }
  return out;
}

export async function toPayConfig(db, h) { return { ...DEFAULT, ...((await h.getSetting(db, 'toPaySheet')) || {}) }; }

/** Read the "to pay" tab and bring the bills up to date. */
export async function syncToPay(env, h) {
  const db = env.DB;
  await db.batch(TOPAY_SCHEMA.map((q) => db.prepare(q)));
  const cfg = await toPayConfig(db, h);
  if (cfg.enabled === false) return { skipped: 'turned off' };
  const map = { ...DEFAULT_SHEET, ...((await h.getSetting(db, 'expenseSheet')) || {}) }; // the same category / account links as the expenses sheet
  const rows = await readRows(cfg);
  const { cats, accs } = await catalog(db);
  const known = new Map((await db.prepare('SELECT * FROM topay_rows').all()).results.map((r) => [r.key, r]));
  const owner = await db.prepare("SELECT id FROM users WHERE (',' || roles || ',') LIKE '%,owner,%' ORDER BY id LIMIT 1").first();
  const now = h.nowIso(), today = now.slice(0, 10);
  const res = { rows: rows.length, bills: 0, paid: 0, done: 0, incomplete: 0, unmapped: 0, removed: 0 };
  const current = new Set(rows.map((r) => r.key)), adopted = new Set();
  const save = (r, status, extra = {}) => db.prepare(`INSERT INTO topay_rows (key, row_no, date, category, description, method, amount, usd, notes, status, expense_id, detail, seen_at, changed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET row_no = excluded.row_no, notes = excluded.notes, status = excluded.status,
    expense_id = excluded.expense_id, detail = excluded.detail, seen_at = excluded.seen_at,
    changed_at = CASE WHEN topay_rows.status = excluded.status THEN topay_rows.changed_at ELSE excluded.changed_at END`)
    .bind(r.key, r.row_no, r.date, r.category, r.description, r.method, r.amount, r.usd, r.notes, status, extra.expense_id ?? null, extra.detail ?? null, now, now).run();
  const markPaid = async (k, why) => {
    const e = k.expense_id ? await db.prepare('SELECT id, status FROM expenses WHERE id = ? AND deleted = 0').bind(k.expense_id).first() : null;
    if (e && e.status !== 'paid') {
      const acc = accFor(map, accs, k.method);
      await db.prepare("UPDATE expenses SET status = 'paid', paid_date = ?, account_id = coalesce(?, account_id), updated_at = ? WHERE id = ?").bind(today, acc, now, e.id).run();
    }
    return e;
  };

  for (const r of rows) {
    const k = known.get(r.key);
    if (k && ['ignored', 'done', 'paid'].includes(k.status)) { await db.prepare('UPDATE topay_rows SET row_no = ?, notes = ?, seen_at = ? WHERE key = ?').bind(r.row_no, r.notes, now, r.key).run(); continue; }
    if (k?.status === 'bill') {
      if (isDone(r.notes)) { await markPaid(k); await save(r, 'paid', { expense_id: k.expense_id, detail: `Marked DONE in the sheet: bill #${k.expense_id} paid.` }); res.paid++; }
      else {
        await db.prepare('UPDATE topay_rows SET row_no = ?, notes = ?, date = coalesce(?, date), seen_at = ? WHERE key = ?').bind(r.row_no, r.notes, r.date, now, r.key).run();
        // a date read wrong before (12/18/2026 read as day/month): the bill follows
        if (r.date && k.date && r.date !== k.date && k.expense_id) await db.prepare("UPDATE expenses SET date = CASE WHEN date = ? THEN ? ELSE date END, due_date = CASE WHEN due_date = ? THEN ? ELSE due_date END, updated_at = ? WHERE id = ? AND status <> 'paid'").bind(k.date, r.date, k.date, r.date, now, k.expense_id).run();
      }
      continue;
    }
    if (isDone(r.notes)) { await save(r, 'done', { detail: 'DONE in the sheet when first read: already paid, no bill made.' }); res.done++; continue; }
    if (!r.amount) { await save(r, 'incomplete', { detail: r.usd ? `Only a USD amount ($${r.usd}): write the TL amount in the sheet.` : 'No amount: write the TL amount in the sheet.' }); res.incomplete++; continue; }
    const cat = catFor(map, cats, r.category);
    if (!cat) { await save(r, 'unmapped', { detail: `Category “${r.category || '(empty)'}” is not linked to a category here.` }); res.unmapped++; continue; }
    const acc = accFor(map, accs, r.method);
    // the same bill under a changed row (its date cleared, a column added or deleted): it keeps its bill
    if (!k) {
      const was = [...known.values()].find((x) => x.status === 'bill' && !current.has(x.key) && !adopted.has(x.key) && fold(x.category) === fold(r.category)
        && fold(x.description) === fold(r.description) && Math.abs((x.amount || 0) - r.amount) <= 1);
      if (was) {
        adopted.add(was.key);
        await db.prepare("UPDATE topay_rows SET status = 'removed', detail = ?, changed_at = ? WHERE key = ?").bind('Row changed in the sheet: its bill moved to the new row.', now, was.key).run();
        await db.prepare('UPDATE expenses SET import_ref = ?, updated_at = ? WHERE id = ?').bind('topay:' + r.key, now, was.expense_id).run();
        if (r.date) await db.prepare("UPDATE expenses SET date = ?, due_date = ? WHERE id = ? AND status <> 'paid'").bind(r.date, r.date, was.expense_id).run();
        await save({ ...r, date: r.date || was.date }, 'bill', { expense_id: was.expense_id, detail: 'Row changed in the sheet: same bill.' });
        continue;
      }
    }
    const due = r.date || k?.date || today;
    // a bill for this row already made (two syncs at once, or a row that was reset): keep it, never a second one
    const mine = await db.prepare("SELECT id, status FROM expenses WHERE deleted = 0 AND import_ref = ? ORDER BY id LIMIT 1").bind('topay:' + r.key).first();
    if (mine) { await save(r, mine.status === 'paid' ? 'paid' : 'bill', { expense_id: mine.id }); continue; }
    // already recorded as paid (e.g. the payment is in the expenses log): no second bill
    // (same amount and same category, within 10 days before to 45 days after: an amount alone is not enough)
    const paidAlready = await db.prepare(`SELECT id, name, date FROM expenses WHERE deleted = 0 AND status = 'paid' AND abs(amount - ?) <= 1 AND category_id = ?
      AND substr(coalesce(import_ref, ''), 1, 6) <> 'topay:' AND julianday(coalesce(paid_date, date)) - julianday(?) BETWEEN -10 AND 45
      AND id NOT IN (SELECT expense_id FROM topay_rows WHERE expense_id IS NOT NULL) LIMIT 1`).bind(r.amount, cat, due).first();
    if (paidAlready) { await save(r, 'done', { expense_id: paidAlready.id, detail: `Already paid: cost #${paidAlready.id} “${paidAlready.name}” (${paidAlready.date}). No bill made.` }); res.done++; continue; }
    const ins = await db.prepare(`INSERT INTO expenses (name, category_id, amount, date, status, due_date, account_id, reason, kind, import_ref, created_at, user_id, currency)
      VALUES (?, ?, ?, ?, 'scheduled', ?, ?, ?, 'regular', ?, ?, ?, 'TRY')`)
      .bind((r.description || r.category || 'Bill').slice(0, 160), cat, r.amount, due, due, acc,
        [`To pay sheet row ${r.row_no}`, r.category, r.method, r.usd ? `$${r.usd}` : '', r.invoice_no ? `invoice ${r.invoice_no}` : '', r.notes, r.extra].filter(Boolean).join(' · ').slice(0, 500),
        'topay:' + r.key, now, owner?.id || 0).run();
    await save({ ...r, date: r.date || due }, 'bill', { expense_id: ins.meta.last_row_id, detail: r.date ? null : 'No date in the sheet: due from the day it was first read.' });
    res.bills++;
  }
  // rows gone from the sheet: an edited row (same description and category still there) replaces its bill; otherwise it was paid
  // (but many bills leaving at once is a change to the sheet's layout, not payments: none is marked paid, the owner is told)
  const gone = [...known.values()].filter((k) => k.status === 'bill' && !current.has(k.key) && !adopted.has(k.key)).length;
  const guard = gone > 3;
  if (guard) res.warning = `${gone} bills left the sheet at once: none was marked paid. Check the “to pay” tab (a column added or deleted?), and mark the paid ones in To pay.`;
  const still = new Set(rows.map((r) => fold(r.category) + '|' + fold(r.description)));
  for (const k of known.values()) {
    if (current.has(k.key) || adopted.has(k.key) || ['removed'].includes(k.status)) continue;
    if (k.status === 'bill' && guard) continue;
    if (k.status === 'bill') {
      if (still.has(fold(k.category) + '|' + fold(k.description))) {
        await db.prepare("UPDATE expenses SET deleted = 1, updated_at = ? WHERE id = ? AND import_ref = ? AND status <> 'paid'").bind(now, k.expense_id, 'topay:' + k.key).run();
        await db.prepare("UPDATE topay_rows SET status = 'removed', detail = ?, changed_at = ? WHERE key = ?").bind(`Changed in the sheet: the old bill #${k.expense_id} was replaced.`, now, k.key).run();
      } else {
        await markPaid(k);
        await db.prepare("UPDATE topay_rows SET status = 'paid', detail = ?, changed_at = ? WHERE key = ?").bind(`Left the sheet: bill #${k.expense_id} marked paid.`, now, k.key).run();
        res.paid++;
      }
    } else await db.prepare("UPDATE topay_rows SET status = 'removed', detail = 'Row no longer in the sheet.', changed_at = ? WHERE key = ?").bind(now, k.key).run();
    res.removed++;
  }
  await h.setSetting(db, 'toPayStatus', { at: now, ok: true, ...res });
  return res;
}

/** Undo: the unpaid bills made from the sheet are deleted (kept in the deleted records) and reading stops until turned on again. */
async function undoImport(db, h, me) {
  const now = h.nowIso();
  const del = await db.prepare("UPDATE expenses SET deleted = 1, updated_at = ? WHERE deleted = 0 AND status <> 'paid' AND substr(coalesce(import_ref, ''), 1, 6) = 'topay:'").bind(now).run();
  const kept = await db.prepare("SELECT COUNT(*) AS n FROM expenses WHERE deleted = 0 AND substr(coalesce(import_ref, ''), 1, 6) = 'topay:'").first();
  await db.prepare('DELETE FROM topay_rows').run();
  await h.setSetting(db, 'toPaySheet', { ...(await toPayConfig(db, h)), enabled: false });
  await h.audit(db, me, 'topay.undo', { deleted: del.meta.changes, keptPaid: kept?.n || 0 });
  return { deleted: del.meta.changes, keptPaid: kept?.n || 0 };
}

//   GET  /api/topay              the bills to pay (from the sheet and entered here), the sheet rows, the reading status
//   POST /api/topay/sync         read the sheet now
//   POST /api/topay/undo         undo the import (unpaid sheet bills deleted, reading turned off)
//   PUT  /api/topay/settings     { enabled }
//   POST /api/topay/pay/<id>     { account_id, date } mark a bill paid
export async function handleToPay({ sub, request, env, me, h }) {
  const db = env.DB;
  h.need(me, 'accountant');
  await db.batch(TOPAY_SCHEMA.map((q) => db.prepare(q)));
  const m = request.method;
  const parts = new URL(request.url).pathname.replace(/^\/management/, '').split('/').filter(Boolean);
  if (sub === 'sync' && m === 'POST') {
    try { return h.json({ ok: true, ...(await syncToPay(env, h)) }); } catch (e) { await h.setSetting(db, 'toPayStatus', { at: h.nowIso(), ok: false, error: e.message }); h.fail(502, e.message); }
  }
  if (sub === 'undo' && m === 'POST') { h.need(me, 'owner'); return h.json({ ok: true, ...(await undoImport(db, h, me)) }); }
  if (sub === 'settings' && m === 'PUT') {
    const b = await h.body(request);
    const cfg = { ...(await toPayConfig(db, h)), enabled: b.enabled !== false };
    if (b.tab) cfg.tab = h.str(b.tab, 100);
    await h.setSetting(db, 'toPaySheet', cfg);
    await h.audit(db, me, 'topay.settings', { enabled: cfg.enabled, tab: cfg.tab });
    let sync = null;
    if (cfg.enabled) { try { sync = await syncToPay(env, h); } catch (e) { sync = { error: e.message }; } }
    return h.json({ ok: true, sync });
  }
  if (sub === 'pay' && m === 'POST') {
    const id = Number(parts[3]);
    const b = await h.body(request);
    const e = await db.prepare('SELECT * FROM expenses WHERE id = ? AND deleted = 0').bind(id).first();
    if (!e) h.fail(404, 'Bill not found.');
    if (e.status === 'paid') h.fail(400, 'Already paid.');
    const acc = Number(b.account_id) || null;
    if (!acc) h.fail(400, 'Choose the account it was paid from.');
    const date = h.isDate?.(b.date) ? b.date : h.nowIso().slice(0, 10);
    const part = Number(b.amount);
    if (part > 0 && part < e.amount - 0.005) {
      const { partPay } = await import('./accounting.js');
      return h.json({ ok: true, ...(await partPay(db, h, me, e, { amount: part, account_id: acc, paid_date: date })) });
    }
    await db.prepare("UPDATE expenses SET status = 'paid', paid_date = ?, account_id = ?, updated_at = ? WHERE id = ?").bind(date, acc, h.nowIso(), id).run();
    await h.audit(db, me, 'topay.pay', { id, account: acc, date });
    return h.json({ ok: true });
  }
  if (m !== 'GET' || sub) h.fail(405, 'Not allowed.');
  const cfg = await toPayConfig(db, h);
  const bills = (await db.prepare(`SELECT e.id, e.name, e.amount, e.date, e.due_date, e.status, e.payee, e.reason, e.import_ref, c.name AS category, a.name AS account
    FROM expenses e LEFT JOIN categories c ON c.id = e.category_id LEFT JOIN money_accounts a ON a.id = e.account_id
    WHERE e.deleted = 0 AND e.status <> 'paid' ORDER BY coalesce(e.due_date, e.date), e.id`).all()).results;
  const rows = (await db.prepare('SELECT * FROM topay_rows ORDER BY row_no').all()).results;
  const accounts = (await db.prepare('SELECT id, name FROM money_accounts WHERE active = 1 ORDER BY name').all()).results;
  return h.json({
    sheet: { ...cfg, link: `https://docs.google.com/spreadsheets/d/${cfg.id}/edit` },
    status: await h.getSetting(db, 'toPayStatus'), bills, rows, accounts, today: h.nowIso().slice(0, 10),
  });
}
