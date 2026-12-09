// "To fix": the documents from Google Drive that are not matched to a cost, and the expenses sheet rows that need a person
// (several possible costs, incomplete, category / account not linked), in one list for the owner, managers and the accountant.
// Each can be fixed here (attach to a cost, choose the cost, new cost, not a cost) and has a comment thread.
//   GET  /api/issues                     { docs, rows, costs, notes }
//   POST /api/issues/note                { kind: 'doc' | 'row', ref, text }  → emails the others who see this list
//   POST /api/issues/doc/<file_id>       { expense_id } | { ignore: true }
//   POST /api/issues/row/<key>           { action: 'link', expense_id } | { action: 'new' } | { action: 'ignore' }
import { DRIVE_SCHEMA } from './driveInvoices.js';
import { SHEET_SCHEMA, rowAction } from './expenseSheet.js';
import { sendMany, SITE } from './email.js';
import { TOPAY_SCHEMA } from './toPay.js';

export const ISSUE_ROUTES = ['issues'];
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS issue_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, ref TEXT NOT NULL,
    user_id INTEGER, user_name TEXT, text TEXT NOT NULL, at TEXT NOT NULL)`,
  'CREATE INDEX IF NOT EXISTS issue_notes_ref ON issue_notes (kind, ref)',
];
const DOC_OPEN = "('no_cost', 'unclear', 'error')";
const ROW_OPEN = "('check', 'incomplete', 'unmapped')";

export async function handleIssues({ sub, request, env, me, h }) {
  const db = env.DB;
  h.need(me, 'manager', 'accountant');
  await db.batch([...DRIVE_SCHEMA, ...SHEET_SCHEMA, ...TOPAY_SCHEMA, ...SCHEMA].map((q) => db.prepare(q)));
  const m = request.method;
  const parts = new URL(request.url).pathname.replace(/^\/management/, '').split('/').filter(Boolean);
  const ref = decodeURIComponent(parts[3] || '');

  if (sub === 'note' && m === 'POST') {
    const b = await h.body(request);
    const kind = ['row', 'doc', 'topay'].includes(b.kind) ? b.kind : h.fail(400, 'Unknown item.');
    const text = h.str(b.text, 2000);
    if (!text) h.fail(400, 'Write a comment.');
    const item = kind === 'doc'
      ? await db.prepare('SELECT name, supplier, total, invoice_date AS date FROM drive_files WHERE file_id = ?').bind(String(b.ref)).first()
      : await db.prepare(`SELECT row_no, description, category, amount, date FROM ${kind === 'topay' ? 'topay_rows' : 'sheet_rows'} WHERE key = ?`).bind(String(b.ref)).first();
    if (!item) h.fail(404, 'Not found.');
    await db.prepare('INSERT INTO issue_notes (kind, ref, user_id, user_name, text, at) VALUES (?, ?, ?, ?, ?, ?)').bind(kind, String(b.ref), me.id, me.name, text, h.nowIso()).run();
    const what = kind === 'doc' ? `the document “${item.name}”${item.total ? ` (${item.total} TL${item.date ? ', ' + item.date : ''})` : ''}`
      : `${kind === 'topay' ? '“to pay” ' : ''}sheet row ${item.row_no} “${item.description || item.category || ''}”${item.amount ? ` (${item.amount} TL${item.date ? ', ' + item.date : ''})` : ''}`;
    const to = (await db.prepare(`SELECT email FROM users WHERE active = 1 AND id <> ? AND email IS NOT NULL AND email <> ''
      AND (roles LIKE '%owner%' OR roles LIKE '%manager%' OR roles LIKE '%accountant%')`).bind(me.id).all()).results.map((u) => u.email);
    const mail = to.length ? await sendMany(env, h, to, `Mariam Coffee: ${me.name} commented on ${kind === 'doc' ? 'a document' : 'a sheet row'} to fix`,
      `${me.name} wrote about ${what}:\n\n${text}\n\nSee it in To fix:\n${SITE}/management/staff`) : { sent: 0 };
    return h.json({ ok: true, emailed: mail.sent });
  }
  if (sub === 'doc' && m === 'POST') {
    const b = await h.body(request);
    const d = await db.prepare('SELECT file_id FROM drive_files WHERE file_id = ?').bind(ref).first();
    if (!d) h.fail(404, 'Document not found.');
    if (b.ignore) {
      await db.prepare("UPDATE drive_files SET status = 'ignored', detail = ?, processed_at = ? WHERE file_id = ?").bind(`Marked “not a cost document” by ${me.name}.`, h.nowIso(), ref).run();
      await h.audit(db, me, 'issues.doc', { file: ref, ignore: true });
      return h.json({ ok: true });
    }
    const { attachToCost } = await import('./driveInvoices.js');
    const r = await attachToCost(env, h, me, ref, b.expense_id);
    await h.audit(db, me, 'issues.doc', { file: ref, expense: b.expense_id });
    return h.json(r);
  }
  if (sub === 'topay' && m === 'POST') {
    const b = await h.body(request);
    if (b.action !== 'ignore') h.fail(400, 'Unknown action.');
    await db.prepare("UPDATE topay_rows SET status = 'ignored', detail = ?, changed_at = ? WHERE key = ?").bind(`Not a bill (marked by ${me.name}).`, h.nowIso(), ref).run();
    await h.audit(db, me, 'issues.topay', { key: ref, action: 'ignore' });
    return h.json({ ok: true });
  }
  if (sub === 'row' && m === 'POST') {
    const b = await h.body(request);
    if (!['link', 'new', 'ignore'].includes(b.action)) h.fail(400, 'Unknown action.');
    await rowAction(env, h, me, ref, b);
    return h.json({ ok: true });
  }
  if (m !== 'GET' || sub) h.fail(405, 'Not allowed.');

  const docs = (await db.prepare(`SELECT file_id, name, folder, link, status, detail, supplier, total, invoice_date FROM drive_files
    WHERE status IN ${DOC_OPEN} ORDER BY invoice_date DESC, name`).all()).results;
  const rows = (await db.prepare(`SELECT key, row_no, date, category, description, method, amount, usd, notes, status, detail FROM sheet_rows
    WHERE status IN ${ROW_OPEN} ORDER BY date DESC, row_no DESC`).all()).results;
  const topay = (await db.prepare(`SELECT key, row_no, date, category, description, method, amount, usd, notes, status, detail FROM topay_rows
    WHERE status IN ('incomplete', 'unmapped') ORDER BY row_no`).all()).results;
  // the costs a document or row could be: the last 6 months, newest first
  const costs = (await db.prepare(`SELECT e.id, e.name, e.amount, e.date, e.payee, c.name AS category FROM expenses e LEFT JOIN categories c ON c.id = e.category_id
    WHERE e.deleted = 0 AND e.date >= date('now', '-6 months') ORDER BY e.date DESC, e.id DESC LIMIT 1500`).all().catch(() => ({ results: [] }))).results;
  const notes = (await db.prepare(`SELECT id, kind, ref, user_name, text, at FROM issue_notes WHERE
      (kind = 'doc' AND ref IN (SELECT file_id FROM drive_files WHERE status IN ${DOC_OPEN}))
      OR (kind = 'row' AND ref IN (SELECT key FROM sheet_rows WHERE status IN ${ROW_OPEN}))
      OR (kind = 'topay' AND ref IN (SELECT key FROM topay_rows WHERE status IN ('incomplete', 'unmapped'))) ORDER BY at`).all()).results;
  // recently fixed, so people see what happened (last 14 days)
  const fixed = (await db.prepare(`SELECT n.kind, n.ref, max(n.at) AS at, coalesce(d.name, 'Row ' || s.row_no) AS name, coalesce(d.detail, s.detail) AS detail
    FROM issue_notes n LEFT JOIN drive_files d ON n.kind = 'doc' AND d.file_id = n.ref LEFT JOIN sheet_rows s ON n.kind = 'row' AND s.key = n.ref
    WHERE n.at >= strftime('%Y-%m-%dT%H:%M:%S', 'now', '-14 days') AND ((n.kind = 'doc' AND d.status NOT IN ${DOC_OPEN}) OR (n.kind = 'row' AND s.status NOT IN ${ROW_OPEN}))
    GROUP BY n.kind, n.ref ORDER BY at DESC LIMIT 30`).all().catch(() => ({ results: [] }))).results;
  return h.json({ docs, rows, topay, costs, notes, fixed });
}
