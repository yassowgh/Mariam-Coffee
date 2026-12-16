// Supplier invoices read by AI (photo, scan or PDF in English, Arabic or Turkish), translated to English,
// saved as an accounting record with its line items, so the cost of every item can be followed over time.
//
//   POST   /api/invoices/read        { images: [dataURL…] } or { text }  -> what the AI read (nothing saved)
//   POST   /api/invoices             invoice + lines + payment          -> saves record + invoice + lines
//   GET    /api/invoices             all saved invoices with their lines (for item costs and history)
//   PATCH  /api/invoice-lines/:id    { item, category_id }              -> rename / merge an item
//
// AI: Claude when ANTHROPIC_API_KEY is set (best for Arabic handwriting), otherwise Cloudflare Workers AI
// (free allowance): several vision models are tried in turn.
import { aiChat, parseJson } from './ai.js';
import { addInvoiceToStock, suggestStock } from './invoiceStock.js';
import { parseSlip } from './slipReader.js';
import { purchaseAfterSave, purchaseBeforeSave } from './purchases.js';

export const INVOICE_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS invoices (id INTEGER PRIMARY KEY AUTOINCREMENT, expense_id INTEGER, supplier TEXT, invoice_no TEXT,
    date TEXT, currency TEXT NOT NULL DEFAULT 'TRY', subtotal REAL, tax REAL, total REAL NOT NULL, lang TEXT, raw TEXT,
    created_at TEXT NOT NULL, user_id INTEGER)`,
  `CREATE TABLE IF NOT EXISTS invoice_lines (id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_id INTEGER NOT NULL, item TEXT NOT NULL,
    desc_orig TEXT, qty REAL, unit TEXT, unit_price REAL, total REAL NOT NULL, category_id INTEGER)`,
  'CREATE INDEX IF NOT EXISTS invoice_lines_item ON invoice_lines (item)',
];

export const INVOICE_PROMPT = `You read supplier invoices, receipts and bank payment slips for MARIAM COFFEE, a café in Istanbul. The document can be in Turkish, Arabic or English (or mixed), printed or handwritten.
Return JSON only, with this shape:
{"doc_type": "invoice" | "payment",
 "supplier": string, "invoice_no": string, "date": "YYYY-MM-DD" or "", "currency": "TRY" | "USD" | "EUR" | other ISO code,
 "category": string, "paid_from": string, "description": string,
 "lang": "tr" | "ar" | "en" | "mixed",
 "lines": [{"desc_orig": string, "item": string, "qty": number, "unit": string, "unit_price": number, "total": number}],
 "subtotal": number, "tax": number, "total": number, "notes": string}
Rules:
- One entry in "lines" per product line of the invoice, in order. Do not invent lines.
- "desc_orig" = the line text exactly as written (original language). "item" = a short, plain ENGLISH product name
  (translate Turkish/Arabic), e.g. "Whole milk 1L", "Paper cups 8oz", "Sugar 1kg". Same product = same English name.
- "unit" in English (piece, kg, g, L, box, pack, bottle…). qty and prices as plain numbers: Turkish "1.250,50" = 1250.5.
- "total" of a line = qty × unit_price as printed (after line discount). Use 0 when something is not on the invoice.
- "tax" = total VAT/KDV. "total" = the amount to pay (genel toplam / الإجمالي).
- Dates: Turkish invoices use DD.MM.YYYY. Write the date as YYYY-MM-DD.
- "notes": anything unclear, in English (e.g. "line 3 partly unreadable").
- doc_type "invoice" = a bill / invoice / shop receipt with products. doc_type "payment" = a bank transfer or payment slip
  (dekont, havale/EFT, "Alıcı", receipt from a bank): it usually has NO product lines; then "lines" is [] and "total" is the amount sent.
- "supplier" = who RECEIVED the money or SOLD the goods. Mariam Coffee (any spelling, e.g. "MAR İ AM COFFEE", "Mariam Kahve") is the
  customer/sender and is NEVER the supplier. On a bank slip it is the receiver ("Alıcı", "Alıcı Adı", "Receiver"), never the bank itself.
- "paid_from": on a bank slip, the sender's bank (e.g. "Kuveyt Türk", "Ziraat"); otherwise "".
- "description": what it was for, in English, from the slip's explanation ("Açıklama") or the products (e.g. "October rent", "Salary Essa").
- "date" = the transaction / invoice date ("İşlem Tarihi", "Fatura Tarihi"), not the print date.
- "category": choose the single best one from the category list given with the document, written exactly as in the list; "" if unsure.`;

const json = (h, obj, status) => h.json(obj, status);
const num = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  let s = String(v ?? '').replace(/[^\d.,-]/g, '');
  if (s.includes(',') && s.includes('.')) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (s.includes(',')) s = /,\d{1,2}$/.test(s) ? s.replace(',', '.') : s.replace(/,/g, '');
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
};
const clean = (o) => {
  const str = (v, n) => String(v ?? '').trim().slice(0, n);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(o?.date || '') ? o.date : '';
  const lines = (Array.isArray(o?.lines) ? o.lines : []).slice(0, 150).map((l) => ({
    desc_orig: str(l.desc_orig ?? l.description, 300), item: str(l.item ?? l.desc_en ?? l.desc_orig, 120),
    qty: num(l.qty ?? l.quantity) || 1, unit: str(l.unit, 20), unit_price: num(l.unit_price ?? l.price), total: num(l.total ?? l.amount),
    // the stock item this line goes into (chosen in the invoice check): { inv_item, factor } or { skip: true }
    stock: l.stock && typeof l.stock === 'object' ? (l.stock.skip ? { skip: true } : { inv_item: Number(l.stock.inv_item) || null, factor: num(l.stock.factor) }) : undefined,
  })).map((l) => ({ ...l, total: l.total || Math.round(l.qty * l.unit_price * 100) / 100, unit_price: l.unit_price || (l.qty ? Math.round((l.total / l.qty) * 100) / 100 : 0) }))
    .filter((l) => l.item || l.desc_orig);
  let supplier = str(o?.supplier, 160);
  if (/m\s*a\s*r\s*[iİı]?\s*a\s*m\s*(coffee|kahve|cafe|café)/i.test(supplier)) supplier = ''; // the café itself is never the supplier
  const docType = o?.doc_type === 'payment' || (!lines.length && o?.doc_type !== 'invoice') ? 'payment' : 'invoice';
  return {
    doc_type: docType, category: str(o?.category, 80), paid_from: str(o?.paid_from, 80), description: str(o?.description, 160),
    supplier, invoice_no: str(o?.invoice_no, 60), date, currency: str(o?.currency || 'TRY', 6).toUpperCase() || 'TRY',
    lang: str(o?.lang, 10), lines, subtotal: num(o?.subtotal), tax: num(o?.tax), total: num(o?.total) || lines.reduce((t, l) => t + l.total, 0), notes: str(o?.notes, 500),
  };
};

export async function handleInvoices({ head, sub, request, env, me, h }) {
  const db = env.DB;
  const m = request.method;

  if (head === 'invoices' && sub === 'read' && m === 'POST') {
    const b = await h.body(request);
    const images = (Array.isArray(b.images) ? b.images : []).filter((u) => typeof u === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(u)).slice(0, 4);
    const text = typeof b.text === 'string' ? b.text.slice(0, 30000) : '';
    if (!images.length && text.trim().length < 20) h.fail(400, 'Add a photo or PDF of the invoice.');
    if (images.reduce((t, u) => t + u.length, 0) > 9 * 1024 * 1024) h.fail(413, 'The photos are too large. Try fewer pages.');
    let out;
    try { out = await readInvoiceDoc(env, db, { images, text, ocr: !!b.ocr }); } catch (e) { return json(h, { error: e.message, tried: e.tried }, 502); }
    await h.audit(db, me, 'invoice.read', { lines: out.invoice.lines.length, by: out.by, type: out.invoice.doc_type });
    return json(h, out);
  }

  if (head === 'invoices' && !sub && m === 'GET') {
    const { results: invs } = await db.prepare(`SELECT i.*, e.status, e.category_id AS expense_category_id, c.name AS category FROM invoices i
      JOIN expenses e ON e.id = i.expense_id LEFT JOIN categories c ON c.id = e.category_id WHERE e.deleted = 0 ORDER BY i.date DESC, i.id DESC`).all();
    const { results: lines } = await db.prepare(`SELECT l.* FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id JOIN expenses e ON e.id = i.expense_id WHERE e.deleted = 0`).all();
    const by = new Map(invs.map((i) => [i.id, { ...i, raw: undefined, lines: [] }]));
    for (const l of lines) by.get(l.invoice_id)?.lines.push(l);
    return json(h, { invoices: [...by.values()] });
  }

  if (head === 'invoices' && !sub && m === 'POST') {
    const b = await h.body(request);
    if (!h.has(me, 'accountant') && !(Number(b.purchase_id) > 0)) h.fail(403, 'Only the accountant saves invoices (managers: only purchase request invoices).');
    const inv = clean(b.invoice || {});
    if (!inv.lines.length && inv.doc_type === 'invoice' && !b.allow_no_lines) h.fail(400, 'The invoice has no lines.');
    if (!(inv.total > 0)) h.fail(400, 'The invoice total is missing.');
    if (!inv.date) h.fail(400, 'Choose the invoice date.');
    // attach: the invoice is the proof of a cost already recorded (e.g. a row of the expenses sheet); no new cost
    const attach = Number(b.attach_expense_id) > 0
      ? await db.prepare('SELECT id, category_id FROM expenses WHERE id = ? AND deleted = 0').bind(Number(b.attach_expense_id)).first() : null;
    if (Number(b.attach_expense_id) > 0 && !attach) h.fail(404, 'That cost does not exist.');
    if (attach && await db.prepare('SELECT id FROM invoices WHERE expense_id = ?').bind(attach.id).first()) h.fail(409, 'That cost already has an invoice.');
    const cat = await db.prepare('SELECT id FROM categories WHERE id = ?').bind(attach ? attach.category_id : Number(b.category_id)).first();
    if (!cat) h.fail(400, 'Choose a category for the invoice.');
    const status = attach ? 'paid' : ['paid', 'scheduled', 'unpaid'].includes(b.status) ? b.status : 'unpaid';
    let account_id = null, paid_date = null, due_date = null;
    if (status === 'paid' && !attach) {
      const acc = await db.prepare('SELECT id FROM money_accounts WHERE id = ?').bind(Number(b.account_id)).first();
      if (!acc) h.fail(400, 'Choose where it was paid from.');
      account_id = acc.id; paid_date = h.isDate(b.paid_date) ? b.paid_date : inv.date;
    } else if (status === 'scheduled') {
      if (!h.isDate(b.due_date)) h.fail(400, 'Choose the date it will be paid.');
      due_date = b.due_date;
    }
    const receipt = b.receipt && /^r_[a-f0-9]{32}$/.test(b.receipt) ? b.receipt : null;
    const now = h.nowIso();
    const name = (inv.doc_type === 'payment'
      ? `Payment to ${inv.supplier || 'payee'}${inv.description ? ' · ' + inv.description : ''}`
      : `Invoice ${inv.supplier || 'supplier'}${inv.invoice_no ? ' #' + inv.invoice_no : ''}`).slice(0, 160);
    const reason = [inv.lines.length ? `${inv.lines.length} lines` : (inv.doc_type === 'payment' ? 'bank / payment slip' : ''), inv.invoice_no && inv.doc_type === 'payment' ? `ref ${inv.invoice_no}` : '', inv.tax ? `VAT ${inv.tax}` : '', inv.currency !== 'TRY' ? `currency ${inv.currency}` : '', inv.notes].filter(Boolean).join(' · ');
    // already saved (same payee, date, amount and reference)? then do not save it twice
    const same = await db.prepare(`SELECT i.id, i.expense_id FROM invoices i JOIN expenses e ON e.id = i.expense_id
      WHERE e.deleted = 0 AND lower(coalesce(i.supplier, '')) = lower(?) AND i.date = ? AND abs(i.total - ?) < 0.01 AND coalesce(i.invoice_no, '') = ? LIMIT 1`)
      .bind(inv.supplier || '', inv.date, inv.total, inv.invoice_no || '').first();
    if (same && !b.force) return json(h, { error: 'This was already saved.', already: true, invoice_id: same.id, expense_id: same.expense_id }, 409);
    // an invoice for an approved purchase request: within the approved amount (+10 %), else back to the owner
    const purchase = Number(b.purchase_id) > 0 ? await purchaseBeforeSave(env, h, me, request, Number(b.purchase_id), inv.total) : null;
    let expenseId = null, invoiceId = null;
    try {
      if (attach) {
        expenseId = attach.id;
        if (inv.supplier) await db.prepare("UPDATE expenses SET payee = coalesce(payee, ?), receipt = coalesce(receipt, ?), updated_at = ? WHERE id = ?").bind(inv.supplier, receipt, now, attach.id).run();
      } else {
        const ex = await db.prepare(`INSERT INTO expenses (name, category_id, amount, date, status, paid_date, due_date, account_id, payee, payee_type, reason, receipt, kind, created_at, user_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'company', ?, ?, 'regular', ?, ?)`)
          .bind(name, cat.id, inv.total, inv.date, status, paid_date, due_date, account_id, inv.supplier || null, reason, receipt, now, me.id).run();
        expenseId = ex.meta.last_row_id;
      }
      const iv = await db.prepare(`INSERT INTO invoices (expense_id, supplier, invoice_no, date, currency, subtotal, tax, total, lang, raw, created_at, user_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(expenseId, inv.supplier, inv.invoice_no, inv.date, inv.currency, inv.subtotal || null, inv.tax || null, inv.total, inv.lang, JSON.stringify(b.raw || null).slice(0, 20000), now, me.id).run();
      invoiceId = iv.meta.last_row_id;
      // a bank / payment slip has no item lines (an empty batch is an error in D1)
      if (inv.lines.length) {
        await db.batch(inv.lines.map((l) => db.prepare('INSERT INTO invoice_lines (invoice_id, item, desc_orig, qty, unit, unit_price, total, category_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .bind(invoiceId, l.item || l.desc_orig, l.desc_orig, l.qty, l.unit, l.unit_price, l.total, cat.id)));
      }
    } catch (e) {
      // all or nothing: remove what was written before the error
      if (invoiceId) await db.prepare('DELETE FROM invoice_lines WHERE invoice_id = ?').bind(invoiceId).run().catch(() => {});
      if (invoiceId) await db.prepare('DELETE FROM invoices WHERE id = ?').bind(invoiceId).run().catch(() => {});
      if (expenseId && !attach) await db.prepare('DELETE FROM expenses WHERE id = ?').bind(expenseId).run().catch(() => {});
      throw e;
    }
    // the invoice's goods go into the inventory (after the invoice is safely saved; a stock error never undoes the invoice)
    let stock = { added: [], notLinked: [] };
    if (inv.doc_type === 'invoice' && inv.lines.length && !b.no_stock) { // no_stock: its goods were added already
      try { stock = await addInvoiceToStock(db, me, inv.lines, `Invoice ${inv.supplier || 'supplier'}${inv.invoice_no ? ' #' + inv.invoice_no : ''}`, now); }
      catch (e) { stock.error = e.message; }
    }
    if (purchase) await purchaseAfterSave(db, h, me, purchase, { invoiceId, expenseId, total: inv.total });
    await h.audit(db, me, 'invoice.save', { invoice: invoiceId, expense: expenseId, total: inv.total, lines: inv.lines.length, stock: stock.added.length, purchase: purchase?.id });
    return json(h, { ok: true, invoice_id: invoiceId, expense_id: expenseId, stock });
  }

  if (head === 'invoice-lines' && sub && m === 'PATCH') {
    const id = Number(sub);
    const b = await h.body(request);
    const item = String(b.item || '').trim().slice(0, 120);
    if (!item) h.fail(400, 'Write the item name.');
    if (b.all_named) {
      // merge: every line with the old name gets the new one
      const r = await db.prepare('UPDATE invoice_lines SET item = ? WHERE lower(item) = lower(?)').bind(item, String(b.all_named)).run();
      await h.audit(db, me, 'invoice.item.rename', { from: b.all_named, to: item, lines: r.meta.changes });
      return json(h, { ok: true, changed: r.meta.changes });
    }
    await db.prepare('UPDATE invoice_lines SET item = ? WHERE id = ?').bind(item, id).run();
    return json(h, { ok: true });
  }
  return h.fail(404, 'Not found');
}

export const INVOICE_ROUTES = ['invoices', 'invoice-lines'];

/** Read an invoice (photos as data URLs, or its text) with the AI, and add the suggestions: duplicate, category,
 *  paying account and stock items. Used by the scanner and by the Google Drive import. */
export async function readInvoiceDoc(env, db, { images = [], text = '', ocr = false, strict = false }) {
    const cats = (await db.prepare('SELECT id, name FROM categories WHERE active = 1').all()).results;
    const accs = (await db.prepare('SELECT name FROM money_accounts WHERE active = 1').all()).results;
    const ctxText = `Category list: ${cats.map((c) => c.name).join(' | ')}\nOur payment accounts (for paid_from, copy the bank and the sender/holder name from the document): ${accs.map((a) => a.name).join(' | ')}\n\n`;
    const ask = (accept) => aiChat(env, db, {
      system: INVOICE_PROMPT,
      text: ctxText + (text ? `Invoice text${ocr ? ' (from OCR, may contain small reading mistakes; fix obvious ones)' : ''}:\n${text}` : `Read this invoice${images.length > 1 ? ` (${images.length} pages, in order)` : ''}. Answer with the JSON only.`),
      images: text ? [] : images, maxTokens: 4000, accept,
    });
    const basic = (o) => { const j = parseJson(o); return !!j && ((Array.isArray(j.lines) && j.lines.length > 0) || num(j.total) > 0); };
    // strict: an answer must have a date and a total, and its lines must add up to the total (with or without VAT);
    // otherwise the next AI in the list reads it again. Only if none manages it, the best plain answer is used.
    const careful = (o) => {
      if (!basic(o)) return false;
      const j = parseJson(o), total = num(j.total), lines = Array.isArray(j.lines) ? j.lines : [];
      if (!(total > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(String(j.date || ''))) return false;
      if (!lines.length) return true;
      const sum = lines.reduce((t, l) => t + (num(l.total ?? l.amount) || num(l.qty ?? l.quantity) * num(l.unit_price ?? l.price) || 0), 0);
      return Math.abs(sum - total) <= 1 || Math.abs(sum + num(j.tax) - total) <= 1;
    };
    let r;
    // bank slips / bill payments / tax receipts with text: the built-in reader, no AI
    const slip = text ? parseSlip(text) : null;
    try {
      if (slip) r = { out: slip, by: 'built-in slip reader (no AI)' };
      else if (strict) { try { r = await ask(careful); } catch { r = await ask(basic); } } else r = await ask(basic);
      if (!slip) r.out = parseJson(r.out);
    } catch (e) {
      throw Object.assign(e, { status: 502 });
    }
    const inv = clean(r.out);
    // a date far from today is a misread year (2020, 2028) or day/month swapped (05.12 read as 12 May): the nearest
    // real date (this or last year, as read or swapped) not after tomorrow is used
    if (/^\d{4}-\d{2}-\d{2}$/.test(inv.date || '')) {
      const now = Date.now(), d = inv.date, [, mo, da] = d.split('-').map(Number);
      const far = (x) => Date.parse(x) > now + 2 * 86400e3 || Date.parse(x) < now - 120 * 86400e3;
      if (far(d)) {
        const y = new Date().getUTCFullYear(), opts = [];
        for (const yy of [y, y - 1]) for (const [m2, d2] of [[mo, da], [da, mo]]) if (m2 >= 1 && m2 <= 12 && d2 >= 1 && d2 <= 31) opts.push(`${yy}-${String(m2).padStart(2, '0')}-${String(d2).padStart(2, '0')}`);
        const best = opts.filter((x) => !far(x)).sort((a, b) => Math.abs(Date.parse(a) - now) - Math.abs(Date.parse(b) - now))[0];
        if (best) { inv.notes = [inv.notes, `Date corrected from ${d} to ${best} (misread).`].filter(Boolean).join(' '); inv.date = best; }
      }
    }
    // a bank slip's amount in words wins over a misread figure (photo or AI)
    if (text) {
      const { wordsAmount } = await import('./slipReader.js');
      const w = wordsAmount(text);
      if (w && inv.total && Math.floor(inv.total) !== w) { inv.notes = [inv.notes, `Amount corrected from ${inv.total} to ${w} (written in words on the slip).`].filter(Boolean).join(' '); inv.total = w; }
    }
    // a second invoice with the same supplier + number (or same supplier, date and total) is probably a duplicate
    const dup = inv.supplier ? await db.prepare(`SELECT i.id, i.date, i.total, i.invoice_no FROM invoices i JOIN expenses e ON e.id = i.expense_id
      WHERE e.deleted = 0 AND lower(i.supplier) = lower(?) AND ((? <> '' AND i.invoice_no = ?) OR (i.date = ? AND abs(i.total - ?) < 0.01)) LIMIT 1`)
      .bind(inv.supplier, inv.invoice_no, inv.invoice_no, inv.date, inv.total).first() : null;
    // suggestions: the category used last time for this supplier (your own choice) wins over the AI's guess
    const suggest = { category_id: null, category_from: null, status: inv.doc_type === 'payment' ? 'paid' : null, account_id: null };
    if (inv.supplier) {
      const prev = await db.prepare(`SELECT category_id FROM expenses WHERE deleted = 0 AND lower(payee) = lower(?) ORDER BY id DESC LIMIT 1`).bind(inv.supplier).first();
      if (prev?.category_id) { suggest.category_id = prev.category_id; suggest.category_from = 'last time'; }
    }
    if (!suggest.category_id && inv.category) {
      const c = cats.find((x) => x.name.toLowerCase() === inv.category.toLowerCase()) || cats.find((x) => x.name.toLowerCase().includes(inv.category.toLowerCase()) || inv.category.toLowerCase().includes(x.name.toLowerCase()));
      if (c) { suggest.category_id = c.id; suggest.category_from = 'AI'; }
    }
    if (inv.paid_from) {
      // the account whose name shares the most words with the payer (bank + person / company); a tie is not guessed
      const fold = (x) => String(x).toLocaleLowerCase('tr').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i');
      const words = [...new Set(fold(inv.paid_from).split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !['bank', 'bankasi', 'katilim', 'limited', 'sirketi', 'ticaret', 'sanayi'].includes(w)))];
      const accs = (await db.prepare("SELECT id, name FROM money_accounts WHERE active = 1 AND type = 'bank'").all()).results;
      const scored = accs.map((a) => ({ id: a.id, n: words.filter((w) => fold(a.name).includes(w)).length })).filter((x) => x.n > 0).sort((x, y) => y.n - x.n);
      if (scored.length && (scored.length === 1 || scored[0].n > scored[1].n)) suggest.account_id = scored[0].id;
    }
    // stock: which inventory item each line goes into (remembered from last time, or matched by name)
    suggest.stock = await suggestStock(db, inv.lines).catch(() => inv.lines.map(() => ({ inv_item: null, factor: null, from: null })));
    return { invoice: inv, by: r.by, duplicate: dup || null, suggest };
}
