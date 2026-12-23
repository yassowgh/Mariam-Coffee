// Invoices from a Google Drive folder, read every hour.
//
// Two ways in (Settings → Google Drive invoices):
//   public link     the folder is shared "anyone with the link"; nothing else to set up (the default)
//   service account a Google service account with Viewer access (works for a private folder) Every hour (cron) the website lists the folder (and its sub-folders), and each new
// photo or PDF is read with the invoice reader:
//   clear      saved as a paid expense (from the account last used for that supplier) with its lines; goods go into stock
//   unclear    not saved; one email to the management says what is missing; Accounting → Google Drive shows a
//              "Check and save" button that opens it in the invoice check
//   duplicate  already saved (same supplier and number, or date and total): skipped
// A supplier never paid before has no known account: the invoice is saved as unpaid and the email asks which account.
//
// PROOF MODE (when the expenses sheet is on, see expenseSheet.js — the default): the sheet is the list of costs, so a
// document never makes a new cost. It is attached to the cost with the same amount (±1 TL) within 5 days:
//   an invoice with lines → its lines are saved with that cost (Item costs) and its goods go into the stock
//   a payment slip / receipt without lines → kept as the proof of payment of that cost
//   no such cost yet → "no cost yet", looked at again every hour (the sheet may be filled later); see Reconciliation

import { readInvoiceDoc, handleInvoices } from './invoices.js';
import { autoStock, addInvoiceToStock } from './invoiceStock.js';
import { sendMany } from './email.js';

export const DRIVE_SCHEMA = [
  // which costs a document proves (one invoice can cover several itemised rows of the expenses sheet)
  `CREATE TABLE IF NOT EXISTS doc_links (file_id TEXT NOT NULL, expense_id INTEGER NOT NULL, PRIMARY KEY (file_id, expense_id))`,
  `CREATE TABLE IF NOT EXISTS drive_files (file_id TEXT PRIMARY KEY, name TEXT, mime TEXT, modified TEXT, link TEXT, folder TEXT,
    status TEXT NOT NULL, detail TEXT, supplier TEXT, total REAL, invoice_date TEXT, invoice_id INTEGER, expense_id INTEGER,
    stock TEXT, tries INTEGER NOT NULL DEFAULT 0, processed_at TEXT, emailed INTEGER NOT NULL DEFAULT 0)`,
];
export const DRIVE_ROUTES = ['drive-invoices'];
const PER_RUN = 6; // files read per hourly run (the AI takes 10-30 s each)
const SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const API = 'https://www.googleapis.com/drive/v3';
const IMAGE = /^image\/(jpeg|png|webp|heic|heif)$/;
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// ---------------------------------------------------------------- Google sign-in with the service account
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64urlStr = (s) => b64url(new TextEncoder().encode(s));

async function accessToken(cfg) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64urlStr(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64urlStr(JSON.stringify({ iss: cfg.client_email, scope: SCOPE, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
  const pem = cfg.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${head}.${claim}`));
  const res = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claim}.${b64url(sig)}` }) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) throw new Error(`Google sign-in failed: ${j.error_description || j.error || res.status}`);
  return j.access_token;
}

async function gget(token, url, asBytes = false) {
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error(res.status === 404 ? 'The folder was not found: share it with the service account email (Viewer).' : `Google Drive answered ${res.status}: ${t.slice(0, 200)}`);
  }
  return asBytes ? new Uint8Array(await res.arrayBuffer()) : res.json();
}

/** Every file in the folder and its sub-folders (3 levels). */
async function listFolder(token, folderId, path = '', depth = 0) {
  const out = [];
  let pageToken = '';
  do {
    const q = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
    const j = await gget(token, `${API}/files?q=${q}&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=nextPageToken,files(id,name,mimeType,modifiedTime,size,webViewLink,thumbnailLink)${pageToken ? '&pageToken=' + pageToken : ''}`);
    for (const f of j.files || []) {
      if (f.mimeType === 'application/vnd.google-apps.folder') { if (depth < 3) out.push(...await listFolder(token, f.id, `${path}${f.name}/`, depth + 1)); }
      else out.push({ ...f, folder: path });
    }
    pageToken = j.nextPageToken || '';
  } while (pageToken);
  return out;
}

const toDataUrl = (bytes, type) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${type};base64,${btoa(s)}`;
};

// ---------------------------------------------------------------- public link (no Google account needed)
const unesc = (t) => t.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
const MIME_BY_EXT = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif' };
async function pget(url, asBytes = false) {
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (MariamCoffee invoices)' }, redirect: 'follow' });
  if (!res.ok) throw new Error(res.status === 404 ? 'The folder was not found or is not shared “anyone with the link”.' : `Google Drive answered ${res.status}.`);
  return asBytes ? { bytes: new Uint8Array(await res.arrayBuffer()), type: res.headers.get('content-type') || '' } : res.text();
}
/** Every file in a public folder and its sub-folders (Google's simple folder view). */
export async function listPublic(folderId, path = '', depth = 0) {
  const html = await pget(`https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(folderId)}`);
  if (depth === 0 && !/flip-entries|flip-contents/.test(html)) throw new Error('This folder is not shared “anyone with the link can view”.');
  const out = [];
  for (const chunk of html.split('<div class="flip-entry" id="entry-').slice(1)) {
    const id = chunk.slice(0, chunk.indexOf('"'));
    const href = (chunk.match(/<a href="([^"]+)"/) || [])[1] || '';
    const name = unesc(((chunk.match(/<div class="flip-entry-title">([\s\S]*?)<\/div>/) || [])[1] || '').trim());
    if (/\/folders\//.test(href)) { if (depth < 4) out.push(...await listPublic(id, `${path}${name}/`, depth + 1)); continue; }
    const ext = (name.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase() || '';
    out.push({ id, name, mimeType: MIME_BY_EXT[ext] || '', modifiedTime: '', webViewLink: `https://drive.google.com/file/d/${id}/view`, folder: path, public: true });
  }
  return out;
}
const publicDownload = (id) => pget(`https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`, true);
const publicPreview = (id) => pget(`https://drive.google.com/thumbnail?id=${encodeURIComponent(id)}&sz=w1600`, true);
const sniff = (b) => (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 ? 'application/pdf' : b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg' : b[0] === 0x89 && b[1] === 0x50 ? 'image/png' : '');

async function pdfText(env, name, bytes) {
  // the built-in PDF reader (free). No other converter: for a scanned page it would describe the picture in words,
  // which is not the invoice — a scanned PDF is read as a picture instead.
  const { pdfToText } = await import('./slipReader.js');
  return pdfToText(bytes);
}

/** A public file as the reader takes it. */
export async function publicDoc(env, f) {
  let type = f.mimeType;
  let bytes = null;
  if (!type || type === 'application/pdf') { const d = await publicDownload(f.id); bytes = d.bytes; type = sniff(bytes) || type; }
  if (type === 'application/pdf') {
    const text = await pdfText(env, f.name, bytes);
    if (text.replace(/\s/g, '').length >= 60) {
      // the page as a picture too, in case the text is not enough (used only if reading the text fails)
      const fallback = async () => { const p = await publicPreview(f.id).catch(() => null); return p?.bytes?.length > 1000 ? [toDataUrl(p.bytes, p.type.includes('png') ? 'image/png' : 'image/jpeg')] : null; };
      return { text: text.slice(0, 30000), mime: type, fallback };
    }
    // a scanned PDF: Google's picture of its first page
    const p = await publicPreview(f.id).catch(() => null);
    if (p?.bytes?.length > 1000) return { images: [toDataUrl(p.bytes, p.type.includes('png') ? 'image/png' : 'image/jpeg')], mime: type };
    throw Object.assign(new Error('Scanned PDF that could not be turned into a picture: upload it as a photo.'), { unclear: true });
  }
  if (IMAGE.test(type) || !type) {
    const p = await publicPreview(f.id).catch(() => null); // 1600 px, also turns iPhone HEIC into JPEG/PNG
    if (p?.bytes?.length > 1000) return { images: [toDataUrl(p.bytes, p.type.includes('png') ? 'image/png' : 'image/jpeg')], mime: type || 'image/jpeg' };
    if (!bytes) bytes = (await publicDownload(f.id)).bytes;
    const t = sniff(bytes);
    if (t.startsWith('image/') && bytes.length < 6 * 1024 * 1024) return { images: [toDataUrl(bytes, t)], mime: t };
    throw Object.assign(new Error('The photo could not be read (too large or an unknown format): upload it as JPG.'), { unclear: true });
  }
  return null;
}

/** The document as the reader takes it: photos as images (made smaller by Google), PDFs as text. */
async function docOf(env, token, f) {
  if (IMAGE.test(f.mimeType)) {
    // Drive's own preview, 1600 px JPEG: smaller for the AI, and it turns iPhone HEIC photos into JPEG
    if (f.thumbnailLink) {
      try {
        const bytes = await gget(token, f.thumbnailLink.replace(/=s\d+$/, '') + '=s1600', true);
        if (bytes.length > 1000) return { images: [toDataUrl(bytes, 'image/jpeg')] };
      } catch { /* fall back to the file itself */ }
    }
    if (/heic|heif/.test(f.mimeType)) throw Object.assign(new Error('iPhone HEIC photo that Google could not convert: upload it as JPG.'), { unclear: true });
    const bytes = await gget(token, `${API}/files/${f.id}?alt=media&supportsAllDrives=true`, true);
    if (bytes.length > 6 * 1024 * 1024) throw Object.assign(new Error('The photo is larger than 6 MB.'), { unclear: true });
    return { images: [toDataUrl(bytes, f.mimeType)] };
  }
  if (f.mimeType === 'application/pdf') {
    const bytes = await gget(token, `${API}/files/${f.id}?alt=media&supportsAllDrives=true`, true);
    const text = await pdfText(env, f.name, bytes);
    if (text.replace(/\s/g, '').length < 60) {
      // a scanned PDF has no text: use Drive's preview image of the first page
      if (f.thumbnailLink) {
        try { return { images: [toDataUrl(await gget(token, f.thumbnailLink.replace(/=s\d+$/, '') + '=s1600', true), 'image/jpeg')] }; } catch { /* below */ }
      }
      throw Object.assign(new Error('Scanned PDF with no text that could not be turned into an image: upload it as a photo.'), { unclear: true });
    }
    return { text: text.slice(0, 30000) };
  }
  return null; // not an invoice file (a sheet, a doc, a video…)
}

// ---------------------------------------------------------------- one run
export async function runDriveImport(env, { only = null } = {}) {
  const db = env.DB;
  const { jobHelpers } = await import('./staff.js'); // loaded here: staff.js also imports this file
  const h = await jobHelpers(env);
  await db.batch(DRIVE_SCHEMA.map((q) => db.prepare(q)));
  await db.prepare('ALTER TABLE drive_files ADD COLUMN parsed TEXT').run().catch(() => {});
  await db.prepare('ALTER TABLE drive_files ADD COLUMN stock_done INTEGER').run().catch(() => {});
  const cfg = await h.getSetting(db, 'driveConfig');
  if (!cfg?.folderId || (cfg.mode !== 'public' && !(cfg.client_email && cfg.private_key))) return { skipped: 'Google Drive is not set up' };
  const isPublic = cfg.mode === 'public';
  const status = { at: new Date().toISOString(), ok: true };
  const result = { saved: 0, unclear: 0, duplicate: 0, skipped: 0, errors: 0, no_cost: 0 };
  try {
    const token = isPublic ? null : await accessToken(cfg);
    const files = isPublic ? await listPublic(cfg.folderId) : await listFolder(token, cfg.folderId);
    status.files = files.length;
    const known = new Map((await db.prepare('SELECT file_id, modified, status, tries FROM drive_files').all()).results.map((r) => [r.file_id, r]));
    // new files, changed files, and errors to try again (3 times)
    const todo = files.filter((f) => {
      if (only && f.id !== only) return false;
      const k = known.get(f.id);
      return !k || (k.modified !== f.modifiedTime && k.status !== 'saved') || (k.status === 'error' && k.tries < 3);
    }).sort((a, b) => (a.modifiedTime < b.modifiedTime ? -1 : 1));
    status.waiting = Math.max(0, todo.length - PER_RUN);
    const owner = await db.prepare("SELECT * FROM users WHERE active = 1 AND (',' || roles || ',') LIKE '%,owner,%' ORDER BY id LIMIT 1").first();
    const me = { ...(owner || { id: 0, roles: 'owner' }), name: 'Google Drive (automatic)' };
    const sheet = await h.getSetting(db, 'expenseSheet');
    const proof = !sheet || sheet.enabled !== false;
    // documents whose cost was deleted (e.g. its row left the expenses sheet): look for their cost again
    for (const d of (await db.prepare(`SELECT file_id, parsed FROM drive_files d WHERE status IN ('saved', 'matched') AND expense_id IN (SELECT id FROM expenses WHERE deleted = 1)
        AND NOT EXISTS (SELECT 1 FROM doc_links l JOIN expenses e ON e.id = l.expense_id WHERE l.file_id = d.file_id AND e.deleted = 0)`).all().catch(() => ({ results: [] }))).results) {
      await db.prepare(`UPDATE drive_files SET status = ?, expense_id = NULL, detail = ? WHERE file_id = ?`).bind(d.parsed ? 'no_cost' : 'unclear',
        d.parsed ? 'Its cost was deleted: looking for its cost again.' : 'Its cost was deleted: choose its cost again.', d.file_id).run();
    }
    // documents that had no cost yet: look again (no new reading needed)
    if (proof) {
      for (const d of (await db.prepare("SELECT * FROM drive_files WHERE status = 'no_cost' AND parsed IS NOT NULL").all()).results) {
        try { const out = await attachProof(env, db, h, me, JSON.parse(d.parsed), d); if (out === 'saved') result.saved++; } catch (e) { console.log('drive re-match', d.name, e.message); }
      }
    }
    for (const f of todo.slice(0, PER_RUN)) {
      const row = { file_id: f.id, name: f.name, mime: f.mimeType, modified: f.modifiedTime, link: f.webViewLink || null, folder: f.folder || '' };
      try {
        const doc = isPublic ? await publicDoc(env, f) : await docOf(env, token, f);
        if (doc?.mime && !row.mime) row.mime = doc.mime;
        if (!doc) { await put(db, { ...row, status: 'skipped', detail: 'Not a photo or PDF.' }); result.skipped++; continue; }
        let r;
        try { r = await readInvoiceDoc(env, db, { images: doc.images, text: doc.text, strict: true }); }
        catch (e) { const imgs = doc.fallback ? await doc.fallback() : null; if (!imgs) throw e; r = await readInvoiceDoc(env, db, { images: imgs, strict: true }); }
        const out = proof ? await attachProof(env, db, h, me, r, row) : await decide(env, db, h, me, r, row);
        result[out]++;
      } catch (e) {
        if (e.unclear) { await put(db, { ...row, status: 'unclear', detail: e.message }); result.unclear++; }
        else { await db.prepare('INSERT INTO drive_files (file_id, name, mime, modified, link, folder, status, detail, tries, processed_at) VALUES (?, ?, ?, ?, ?, ?, \'error\', ?, 1, ?) ON CONFLICT(file_id) DO UPDATE SET status = \'error\', detail = excluded.detail, modified = excluded.modified, tries = drive_files.tries + 1, processed_at = excluded.processed_at')
          .bind(row.file_id, row.name, row.mime, row.modified, row.link, row.folder, String(e.message).slice(0, 300), new Date().toISOString()).run(); result.errors++; }
        // the AI's daily allowance ran out: not the file's fault, so it does not use up one of its 3 tries
        if (/allowance|daily limit|rate.?limit/i.test(e.message)) await db.prepare('UPDATE drive_files SET tries = MAX(0, tries - 1) WHERE file_id = ?').bind(row.file_id).run();
      }
    }
    // errors that failed 3 times become unclear (the management is told)
    await db.prepare("UPDATE drive_files SET status = 'unclear', detail = 'Could not be read 3 times: ' || coalesce(detail, '') WHERE status = 'error' AND tries >= 3").run();
  } catch (e) {
    status.ok = false; status.error = e.message;
  }
  Object.assign(status, result);
  await h.setSetting(db, 'driveStatus', status);
  status.mail = await emailUnclear(env, db);
  return status;
}

async function put(db, r) {
  await db.prepare(`INSERT INTO drive_files (file_id, name, mime, modified, link, folder, status, detail, supplier, total, invoice_date, invoice_id, expense_id, stock, tries, processed_at, emailed)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0) ON CONFLICT(file_id) DO UPDATE SET name = excluded.name, mime = excluded.mime, modified = excluded.modified,
    link = excluded.link, folder = excluded.folder, status = excluded.status, detail = excluded.detail, supplier = excluded.supplier, total = excluded.total,
    invoice_date = excluded.invoice_date, invoice_id = excluded.invoice_id, expense_id = excluded.expense_id, stock = excluded.stock, processed_at = excluded.processed_at,
    emailed = CASE WHEN drive_files.status = excluded.status THEN drive_files.emailed ELSE 0 END`)
    .bind(r.file_id, r.name, r.mime, r.modified, r.link, r.folder, r.status, r.detail || null, r.supplier || null, r.total ?? null, r.invoice_date || null,
      r.invoice_id ?? null, r.expense_id ?? null, r.stock || null, new Date().toISOString()).run();
}

/** Consecutive sheet rows (same day ±1, same payment method, without an invoice yet) whose amounts add up to the total
 *  (rows that left the sheet count too while their cost is kept). */
async function groupMatch(db, inv) {
  if (!(inv.total > 0) || !inv.date) return null;
  const rows = (await db.prepare(`SELECT s.row_no, s.date, s.method, e.id, e.name, e.amount, e.date AS edate FROM sheet_rows s JOIN expenses e ON e.id = s.expense_id
    WHERE s.status IN ('imported', 'linked', 'removed') AND e.deleted = 0 AND abs(julianday(s.date) - julianday(?)) <= 1
      AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.expense_id = e.id) AND NOT EXISTS (SELECT 1 FROM doc_links l WHERE l.expense_id = e.id)
    ORDER BY s.date, s.method, s.row_no`).bind(inv.date).all().catch(() => ({ results: [] }))).results;
  const groups = new Map();
  for (const r of rows) { const k = `${r.date}|${r.method}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  // an exact sum first (to the kuruş), then within 1 TL: a near sum must not take rows that belong to another receipt
  for (const tol of [0.05, 1]) {
    for (const g of groups.values()) {
      for (let a = 0; a < g.length; a++) {
        let sum = 0;
        for (let b = a; b < g.length; b++) {
          if (b > a && g[b].row_no - g[b - 1].row_no > 2) break; // consecutive rows (a blank row allowed)
          sum += g[b].amount;
          if (b > a && Math.abs(sum - inv.total) <= tol) return g.slice(a, b + 1).map((x) => ({ id: x.id, name: x.name, amount: x.amount, date: x.edate }));
          if (sum > inv.total + 1) break;
        }
      }
    }
  }
  return null;
}

/** Proof mode: attach the document to the cost it proves. Returns 'saved' | 'unclear' | 'duplicate' | 'no_cost'. */
async function attachProof(env, db, h, me, r, row) {
  const inv = r.invoice, sg = r.suggest || {};
  // the folder's date (e.g. ".../26-11-2026/") corrects a misread year, or gives the date when none could be read
  const fd = String(row.folder || '').match(/(\d{1,2})-(\d{1,2})-(20\d{2})/);
  if (fd) {
    const folderDate = `${fd[3]}-${fd[2].padStart(2, '0')}-${fd[1].padStart(2, '0')}`;
    if (!inv.date) inv.date = folderDate;
    else if (inv.date.slice(0, 4) !== fd[3] && Math.abs(Date.parse(fd[3] + inv.date.slice(4)) - Date.parse(folderDate)) <= 40 * 86400e3) inv.date = fd[3] + inv.date.slice(4);
  } else if (inv.date && row.modified) {
    // no date in the folder name: the upload date's year corrects a misread year (e.g. 2024 for a receipt uploaded in 2026)
    const y = row.modified.slice(0, 4), fixed = y + inv.date.slice(4);
    if (inv.date.slice(0, 4) !== y && Math.abs(Date.parse(fixed) - Date.parse(row.modified)) <= 40 * 86400e3) inv.date = fixed;
  }
  const base = { ...row, supplier: inv.supplier || null, total: inv.total || null, invoice_date: inv.date || null };
  const keep = async () => db.prepare('UPDATE drive_files SET parsed = ? WHERE file_id = ?').bind(JSON.stringify({ invoice: inv, suggest: sg, by: r.by }).slice(0, 60000), row.file_id).run();
  const missing = [];
  if (!(inv.total > 0)) missing.push('the total could not be read');
  if (!inv.date) missing.push('the date could not be read');
  const lines = inv.lines || [];
  if (lines.length) {
    const sum = r2(lines.reduce((t, l) => t + (Number(l.total) || 0), 0)), withVat = r2(sum + (Number(inv.tax) || 0));
    if (Math.abs(sum - inv.total) > 1 && Math.abs(withVat - inv.total) > 1) missing.push(`the lines add up to ${sum} TL${inv.tax ? ` (+ VAT ${inv.tax})` : ''} but the total is ${inv.total} TL`);
  }
  if (missing.length) { await put(db, { ...base, status: 'unclear', detail: `Not read clearly: ${missing.join('; ')}.` }); await keep(); return 'unclear'; }
  const withLines = inv.doc_type !== 'payment' && lines.length > 0;
  const cands = (await db.prepare(`SELECT e.id, e.name, e.amount, e.date, e.import_ref,
      (SELECT COUNT(*) FROM invoices i WHERE i.expense_id = e.id) AS invs,
      (SELECT COUNT(*) FROM drive_files d WHERE d.expense_id = e.id AND d.status = 'matched' AND d.file_id <> ?) AS slips,
      abs(julianday(coalesce(e.paid_date, e.date)) - julianday(?)) AS days
    FROM expenses e WHERE e.deleted = 0 AND (abs(e.amount - ?) <= ? OR abs(e.amount + coalesce(e.fees, 0) - ?) <= ?)`)
    .bind(row.file_id, inv.date, inv.total, Math.max(1, inv.total * 0.002), inv.total, Math.max(1, inv.total * 0.002)).all()).results
    .filter((e) => e.days <= 5 && (withLines ? !e.invs : !e.slips)).sort((a, b) => a.days - b.days || (b.import_ref?.startsWith('sheet:') ? 1 : 0) - (a.import_ref?.startsWith('sheet:') ? 1 : 0));
  // one receipt written in the sheet line by line: consecutive rows of the same day and payment that add up to it
  let group = null;
  if (!cands.length) group = await groupMatch(db, inv);
  const done = await db.prepare('SELECT stock_done, stock FROM drive_files WHERE file_id = ?').bind(row.file_id).first().catch(() => null);
  if (!cands.length && !group) {
    // the goods were bought whatever the cost row says: they go into the stock now, once
    let stockNote = done?.stock || null, extra = '';
    if (withLines && !done?.stock_done) {
      const auto = await autoStock(env, db, lines, sg.stock);
      const st = await addInvoiceToStock(db, me, auto.lines, `Invoice ${inv.supplier || 'supplier'}${inv.invoice_no ? ' #' + inv.invoice_no : ''}`, new Date().toISOString());
      stockNote = st.added?.length ? st.added.map((a) => `${a.name} +${a.qty} ${a.unit}`).join(', ') : null;
      extra = auto.created.length ? ` New stock items: ${auto.created.join(', ')}.` : '';
      await db.prepare('UPDATE drive_files SET stock_done = 1 WHERE file_id = ?').bind(row.file_id).run().catch(() => {});
    }
    await put(db, { ...base, status: 'no_cost', stock: stockNote, detail: `No cost of ${inv.total} TL around ${inv.date} in the expenses sheet yet (looked at again every hour).${withLines ? ' Its goods are in the stock.' : ''}${extra}` }); await keep(); return 'no_cost';
  }
  if (group) cands.unshift({ ...group[0], days: 0, group });
  if (!cands[0].group && cands.length > 1 && cands[0].days === cands[1].days) {
    await put(db, { ...base, status: 'no_cost', detail: `Several costs of ${inv.total} TL around ${inv.date}: ${cands.slice(0, 4).map((e) => `#${e.id} “${e.name}”`).join(', ')}. Choose one in Reconciliation.` }); await keep(); return 'no_cost';
  }
  const e = cands[0];
  const covered = e.group || [e];
  const linkAll = () => db.batch(covered.map((c) => db.prepare('INSERT OR IGNORE INTO doc_links (file_id, expense_id) VALUES (?, ?)').bind(row.file_id, c.id)));
  const what = e.group ? `${covered.length} rows of the expenses sheet (${covered.map((c) => `#${c.id}`).join(', ')}, together ${r2(covered.reduce((t, c) => t + c.amount, 0))} TL, ${e.date})` : `cost #${e.id} “${e.name}” (${e.amount} TL, ${e.date})`;
  // read before and saved as an invoice (its cost was deleted since): the same invoice moves to this cost, nothing added again
  const before = withLines ? await db.prepare('SELECT id FROM invoices WHERE raw LIKE ? ORDER BY id DESC LIMIT 1').bind(`%"drive":"${row.file_id}"%`).first().catch(() => null) : null;
  if (before) {
    await db.prepare('UPDATE invoices SET expense_id = ? WHERE id = ?').bind(e.id, before.id).run();
    await put(db, { ...base, status: 'saved', expense_id: e.id, invoice_id: before.id, detail: `Attached again to ${what} (its earlier cost was deleted).`, stock: done?.stock || null });
  } else if (withLines) {
    // every line into the stock: remembered links, name matches, or the AI (one short text request); new items are added
    const auto = await autoStock(env, db, lines, sg.stock);
    const stockLines = auto.lines;
    const res = await handleInvoices({ head: 'invoices', sub: undefined, request: { method: 'POST', b: { invoice: { ...inv, lines: stockLines }, attach_expense_id: e.id, no_stock: !!done?.stock_done, raw: { by: `Google Drive: ${r.by}`, drive: row.file_id, file: row.name } }, url: 'https://mariamcoffeeshop.com/management/api/invoices' }, env, me, h });
    const j = await res.json();
    if (res.status === 409) { await put(db, { ...base, status: 'duplicate', detail: j.error || 'Already saved.' }); return 'duplicate'; }
    if (!res.ok) throw new Error(j.error || `Saving failed (${res.status})`);
    const st = j.stock || {};
    await put(db, { ...base, status: 'saved', expense_id: e.id, invoice_id: j.invoice_id, detail: [`Attached to ${what}.`, auto.created.length ? `New stock items: ${auto.created.join(', ')}.` : '', st.notLinked?.length ? `Not added to stock: ${st.notLinked.join(', ')}` : ''].filter(Boolean).join(' '),
      stock: st.added?.length ? st.added.map((a) => `${a.name} +${a.qty} ${a.unit}`).join(', ') : done?.stock || null });
  } else {
    await put(db, { ...base, status: 'matched', expense_id: e.id, detail: `Proof of payment for ${what}.` });
  }
  await linkAll();
  await keep();
  return 'saved';
}

/** Reconciliation: attach a document (already read) to the cost someone chose. */
export async function attachToCost(env, h, me, fileId, expenseId) {
  const db = env.DB;
  const d = await db.prepare('SELECT * FROM drive_files WHERE file_id = ?').bind(fileId).first();
  if (!d) h.fail(404, 'Document not found.');
  const e = await db.prepare('SELECT id, name, amount, date FROM expenses WHERE id = ? AND deleted = 0').bind(Number(expenseId)).first();
  if (!e) h.fail(404, 'That cost does not exist.');
  if (!d.parsed) {
    // not read clearly: attached as proof only (its items, if any, are not added to the stock)
    await db.prepare("UPDATE drive_files SET status = 'matched', expense_id = ?, detail = ?, processed_at = ? WHERE file_id = ?")
      .bind(e.id, `Not read clearly; attached by ${me.name} to cost #${e.id} “${e.name}” as proof only (items not added to the stock).`, h.nowIso(), d.file_id).run();
    await db.prepare('INSERT OR IGNORE INTO doc_links (file_id, expense_id) VALUES (?, ?)').bind(d.file_id, e.id).run();
    return { ok: true, proofOnly: true };
  }
  const p = JSON.parse(d.parsed), inv = p.invoice;
  const row = { file_id: d.file_id, name: d.name, mime: d.mime, modified: d.modified, link: d.link, folder: d.folder };
  const base = { ...row, supplier: inv.supplier || null, total: inv.total || null, invoice_date: inv.date || null };
  if (inv.doc_type !== 'payment' && inv.lines?.length) {
    const { lines } = await autoStock(env, db, inv.lines, p.suggest?.stock);
    const res = await handleInvoices({ head: 'invoices', sub: undefined, request: { method: 'POST', b: { invoice: { ...inv, lines }, attach_expense_id: e.id, raw: { by: `Google Drive: ${p.by}`, drive: d.file_id, file: d.name, linkedBy: me.name } }, url: 'https://mariamcoffeeshop.com/management/api/invoices' }, env, me, h });
    const j = await res.json();
    if (!res.ok) h.fail(res.status, j.error || 'Could not attach it.');
    await put(db, { ...base, status: 'saved', expense_id: e.id, invoice_id: j.invoice_id, detail: `Attached by ${me.name} to cost #${e.id} “${e.name}”${Math.abs(e.amount - inv.total) > 1 ? ` (the cost is ${e.amount} TL, the document ${inv.total} TL)` : ''}.` });
  } else {
    await put(db, { ...base, status: 'matched', expense_id: e.id, detail: `Proof of payment for cost #${e.id} “${e.name}”, chosen by ${me.name}${Math.abs(e.amount - inv.total) > 1 ? ` (the cost is ${e.amount} TL, the document ${inv.total} TL)` : ''}.` });
  }
  await db.prepare('UPDATE drive_files SET parsed = ? WHERE file_id = ?').bind(d.parsed, d.file_id).run();
  await db.prepare('INSERT OR IGNORE INTO doc_links (file_id, expense_id) VALUES (?, ?)').bind(d.file_id, e.id).run();
  return { ok: true };
}

/** Save a clearly read invoice, or say what is not clear. Returns 'saved' | 'unclear' | 'duplicate'. */
async function decide(env, db, h, me, r, row) {
  const inv = r.invoice, sg = r.suggest || {};
  const base = { ...row, supplier: inv.supplier || null, total: inv.total || null, invoice_date: inv.date || null };
  if (r.duplicate) { await put(db, { ...base, status: 'duplicate', detail: `Already saved: ${inv.supplier} ${r.duplicate.invoice_no ? '#' + r.duplicate.invoice_no : ''} on ${r.duplicate.date} (${r.duplicate.total} TL).` }); return 'duplicate'; }
  // the same cost already in the records (entered by hand, imported, or its invoice/slip read before)?
  const near = inv.total > 0 && inv.date ? (await db.prepare(`SELECT e.id, e.name, e.amount, e.fees, e.date, e.status, e.payee, e.account_id FROM expenses e
    WHERE e.deleted = 0 AND abs(e.amount - ?) <= 1 AND abs(julianday(coalesce(e.paid_date, e.date, e.due_date)) - julianday(?)) <= 10 ORDER BY abs(julianday(coalesce(e.paid_date, e.date)) - julianday(?)) LIMIT 5`)
    .bind(inv.total, inv.date, inv.date).all()).results : [];
  const sameName = (a, b) => { const w = (x) => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9\u0600-\u06ff]+/).filter((t) => t.length >= 4); const A = w(a); return !A.length || w(b).some((t) => A.includes(t)); };
  if (inv.doc_type === 'payment') {
    // a bank slip pays a cost: mark the open one paid, or it is already recorded, or it is the record itself
    const open = near.find((e) => e.status !== 'paid' && sameName(e.payee, inv.supplier));
    if (open) {
      const acc = sg.account_id || open.account_id || null;
      if (!acc) { await put(db, { ...base, status: 'unclear', detail: `Pays record #${open.id} “${open.name}” (${open.amount} TL) but the account it was paid from is not known: which account?` }); return 'unclear'; }
      await db.prepare("UPDATE expenses SET status = 'paid', paid_date = ?, account_id = ?, updated_at = ? WHERE id = ?").bind(inv.date, acc, new Date().toISOString(), open.id).run();
      await h.audit(db, me, 'expense.paid', { id: open.id, from: 'Google Drive slip', file: row.name });
      await put(db, { ...base, status: 'saved', detail: `Payment slip: marked record #${open.id} “${open.name}” as paid.`, expense_id: open.id });
      return 'saved';
    }
    const paid = near.find((e) => e.status === 'paid');
    if (paid) { await put(db, { ...base, status: 'duplicate', detail: `Already recorded: #${paid.id} “${paid.name}” ${paid.amount} TL on ${paid.date}.` }); return 'duplicate'; }
  } else if (near.length) {
    const d = near.find((e) => sameName(e.payee, inv.supplier)) || null;
    if (d) { await put(db, { ...base, status: 'unclear', detail: `Not saved: record #${d.id} “${d.name}” (${d.amount} TL, ${d.date}) looks like the same cost. Is this invoice a different one?` }); return 'unclear'; }
  }
  const missing = [];
  if (inv.doc_type === 'payment' && !sg.account_id) missing.push(`payment slip${inv.paid_from ? ` from “${inv.paid_from}”` : ''}: which account was it paid from?`);
  if (!(inv.total > 0)) missing.push('the total could not be read');
  if (!inv.date) missing.push('the date could not be read');
  if (!inv.supplier) missing.push('the supplier could not be read');
  if (!sg.category_id) missing.push(`the category is not known (${inv.doc_type === 'payment' ? 'what was this payment for?' : 'new supplier'})`);
  if (inv.lines.length) {
    const sum = r2(inv.lines.reduce((t, l) => t + (Number(l.total) || 0), 0));
    const withVat = r2(sum + (Number(inv.tax) || 0));
    if (Math.abs(sum - inv.total) > 1 && Math.abs(withVat - inv.total) > 1) missing.push(`the lines add up to ${sum} TL${inv.tax ? ` (+ VAT ${inv.tax})` : ''} but the total is ${inv.total} TL`);
  }
  if (missing.length) { await put(db, { ...base, status: 'unclear', detail: `Not saved: ${missing.join('; ')}.` }); return 'unclear'; }
  // paid from the account last used for this supplier; never paid before → unpaid, and ask
  const last = await db.prepare("SELECT account_id FROM expenses WHERE deleted = 0 AND status = 'paid' AND account_id IS NOT NULL AND lower(payee) = lower(?) ORDER BY coalesce(paid_date, date) DESC, id DESC LIMIT 1").bind(inv.supplier).first();
  const accountId = sg.account_id || last?.account_id || null;
  // stock: lines remembered from earlier invoices, or matched by name with a known unit conversion
  const lines = inv.lines.map((l, i) => {
    const s = sg.stock?.[i];
    return { ...l, stock: s?.from === 'skip' ? { skip: true } : s?.inv_item && s.factor > 0 ? { inv_item: s.inv_item, factor: s.factor } : undefined };
  });
  const body = { invoice: { ...inv, lines }, category_id: sg.category_id, status: accountId ? 'paid' : 'unpaid', account_id: accountId, paid_date: inv.date,
    raw: { by: `Google Drive: ${r.by}`, drive: row.file_id, file: row.name }, allow_no_lines: !inv.lines.length };
  const res = await handleInvoices({ head: 'invoices', sub: undefined, request: { method: 'POST', b: body, url: 'https://mariamcoffeeshop.com/management/api/invoices' }, env, me, h });
  const j = await res.json();
  if (res.status === 409) { await put(db, { ...base, status: 'duplicate', detail: 'Already saved.' }); return 'duplicate'; }
  if (!res.ok) throw new Error(j.error || `Saving failed (${res.status})`);
  const st = j.stock || {};
  const notes = [];
  if (inv.doc_type === 'payment') notes.push('Saved from a payment slip (the slip is the proof of payment).');
  if (!accountId) notes.push('saved as UNPAID: which account paid it? (first invoice from this supplier)');
  if (st.notLinked?.length) notes.push(`not added to stock (no stock item linked yet): ${st.notLinked.join(', ')}`);
  await put(db, { ...base, status: accountId ? 'saved' : 'saved_unpaid', detail: notes.join('; ') || null, invoice_id: j.invoice_id, expense_id: j.expense_id,
    stock: st.added?.length ? st.added.map((a) => `${a.name} +${a.qty} ${a.unit}`).join(', ') : null });
  return 'saved';
}

/** One email to the management with the invoices that need more information. */
async function emailUnclear(env, db) {
  const rows = (await db.prepare("SELECT * FROM drive_files WHERE emailed = 0 AND (status = 'unclear' OR (status = 'saved_unpaid')) ORDER BY processed_at").all()).results;
  if (!rows.length) return null;
  const { results } = await db.prepare("SELECT email FROM users WHERE active = 1 AND email IS NOT NULL AND email <> '' AND ((',' || roles || ',') LIKE '%,owner,%' OR (',' || roles || ',') LIKE '%,manager,%' OR (',' || roles || ',') LIKE '%,accountant,%')").all();
  const to = [...new Set(results.map((x) => x.email.toLowerCase()))];
  if (!to.length) return { sent: 0, failed: ['no management email addresses'] };
  const text = `${rows.length} invoice${rows.length === 1 ? '' : 's'} from the Google Drive folder need${rows.length === 1 ? 's' : ''} more information:\n\n`
    + rows.map((r) => `• ${r.folder || ''}${r.name}${r.supplier ? ` · ${r.supplier}` : ''}${r.total ? ` · ${r.total} TL` : ''}${r.invoice_date ? ` · ${r.invoice_date}` : ''}\n  ${r.detail || ''}${r.link ? `\n  File: ${r.link}` : ''}`).join('\n\n')
    + '\n\nPlease reply with the missing details, or finish them yourself in Accounting → Google Drive → “Check and save”:\nhttps://mariamcoffeeshop.com/management/staff';
  const h = { getSetting: async (d, key) => { const r = await d.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first(); return r ? JSON.parse(r.value) : null; } };
  const mail = await sendMany(env, h, to, `Mariam Coffee: ${rows.length} invoice${rows.length === 1 ? '' : 's'} from Google Drive need${rows.length === 1 ? 's' : ''} more information`, text);
  if (mail.sent) await db.batch(rows.map((r) => db.prepare('UPDATE drive_files SET emailed = 1 WHERE file_id = ?').bind(r.file_id)));
  return mail;
}

// ---------------------------------------------------------------- the page and the set-up
//   GET  /api/drive-invoices                 status and files (accountant, owner)
//   GET  /api/drive-invoices/file/:id        the file itself, to check it in the invoice check
//   POST /api/drive-invoices/run             read now (owner, accountant)
//   POST /api/drive-invoices/:id/done        { invoice_id } after it was saved by hand; or { ignore: true }
//   GET/PUT /api/drive-invoices/setup        { key: service-account JSON, folder: link or id } (owner)
export async function handleDriveInvoices({ sub, request, env, me, h, ctx }) {
  const db = env.DB;
  await db.batch(DRIVE_SCHEMA.map((q) => db.prepare(q)));
  const m = request.method;
  const parts = new URL(request.url).pathname.replace(/^\/management/, '').split('/').filter(Boolean);
  if (sub === 'setup') {
    h.need(me, 'owner');
    if (m === 'GET') { const c = await h.getSetting(db, 'driveConfig'); return h.json({ mode: c?.mode || (c?.client_email ? 'account' : null), client_email: c?.client_email || null, folderId: c?.folderId || null, project: c?.project_id || null }); }
    if (m === 'PUT') {
      const b = await h.body(request);
      const cur = (await h.getSetting(db, 'driveConfig')) || {};
      const next = { ...cur };
      if (b.key) {
        let k;
        try { k = typeof b.key === 'string' ? JSON.parse(b.key) : b.key; } catch { h.fail(400, 'The key is not valid JSON: paste the whole .json file you downloaded.'); }
        if (!k.client_email || !k.private_key) h.fail(400, 'This is not a service-account key (it has no client_email / private_key).');
        Object.assign(next, { client_email: k.client_email, private_key: k.private_key, project_id: k.project_id || null });
      }
      if (b.folder) {
        const id = String(b.folder).match(/folders\/([\w-]{10,})/)?.[1] || String(b.folder).match(/^[\w-]{10,}$/)?.[0];
        if (!id) h.fail(400, 'Paste the folder link (https://drive.google.com/drive/folders/…).');
        next.folderId = id;
      }
      next.mode = b.mode === 'account' ? 'account' : b.mode === 'public' ? 'public' : (b.key || (cur.mode === 'account' && cur.client_email) ? 'account' : 'public');
      if (!next.folderId) h.fail(400, 'Paste the folder link.');
      if (next.mode === 'account' && !next.client_email) h.fail(400, 'Add the service-account key, or use the public link.');
      // check it works before saving
      let count = null;
      try {
        if (next.mode === 'public') count = (await listPublic(next.folderId)).length;
        else { const t = await accessToken(next); await gget(t, `${API}/files/${next.folderId}?supportsAllDrives=true&fields=id,name`); }
      } catch (e) { h.fail(400, e.message); }
      await h.setSetting(db, 'driveConfig', next);
      await h.audit(db, me, 'drive.setup', { email: next.client_email, folder: next.folderId });
      return h.json({ ok: true, mode: next.mode, client_email: next.client_email || null, folderId: next.folderId, files: count });
    }
    h.fail(405, 'Not allowed.');
  }
  h.need(me, 'accountant');
  if (sub === 'run' && m === 'POST') {
    const b = await h.body(request).catch(() => ({}));
    const r = await runDriveImport(env, { only: b?.only || null });
    return h.json(r);
  }
  if (sub === 'file' && m === 'GET') {
    const id = parts[3];
    const row = await db.prepare('SELECT * FROM drive_files WHERE file_id = ?').bind(id || '').first();
    if (!row) h.fail(404, 'Not found.');
    const cfg = await h.getSetting(db, 'driveConfig');
    const bytes = cfg?.mode === 'public' ? (await publicDownload(row.file_id)).bytes : await gget(await accessToken(cfg), `${API}/files/${row.file_id}?alt=media&supportsAllDrives=true`, true);
    return new Response(bytes, { headers: { 'content-type': row.mime || sniff(bytes) || 'application/octet-stream', 'cache-control': 'private, no-store' } });
  }
  if (sub && parts[3] === 'done' && m === 'POST') {
    const b = await h.body(request);
    if (b.ignore) await db.prepare("UPDATE drive_files SET status = 'ignored', detail = ?, processed_at = ? WHERE file_id = ?").bind(`Marked “not an invoice” by ${me.name}.`, h.nowIso(), sub).run();
    else await db.prepare("UPDATE drive_files SET status = 'saved', detail = ?, invoice_id = ?, processed_at = ? WHERE file_id = ?").bind(`Checked and saved by ${me.name}.`, Number(b.invoice_id) || null, h.nowIso(), sub).run();
    return h.json({ ok: true });
  }
  if (m === 'GET' && !sub) {
    const cfg = await h.getSetting(db, 'driveConfig');
    const files = (await db.prepare('SELECT * FROM drive_files ORDER BY processed_at DESC LIMIT 500').all()).results;
    const sheet = await h.getSetting(db, 'expenseSheet');
    return h.json({ proof: !sheet || sheet.enabled !== false, setUp: !!cfg?.folderId, mode: cfg?.mode || 'account', client_email: cfg?.client_email || null, folderId: cfg?.folderId || null, status: await h.getSetting(db, 'driveStatus'), files });
  }
  h.fail(405, 'Not allowed.');
}
