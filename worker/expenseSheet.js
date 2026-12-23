// The expenses sheet (Google Sheets, tab "سجل المصروفات والمدفوعات") is the list of the café's costs from 18 Nov 2026.
// Every hour each row becomes a cost here (paid, from the account in the "payment" column):
//   imported    a new cost was made for the row
//   linked      the same cost was already here (same amount ±1 TL within 3 days): the row points to it, nothing added
//   check       several costs could be the same one: someone chooses in Accounting → Reconciliation
//   incomplete  no date, no TL amount (USD only) or no payment method: waits until the row is completed
//   unmapped    its category or payment method is not linked to a category / account yet (set in Reconciliation)
//   removed     the row is no longer in the sheet: a cost made for it is deleted (kept in the deleted records)
// A row that is edited in the sheet counts as removed + new. Invoices from Google Drive are attached to these costs as
// proof (see driveInvoices.js); Reconciliation shows costs without proof and proof without a cost.

export const SHEET_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS doc_links (file_id TEXT NOT NULL, expense_id INTEGER NOT NULL, PRIMARY KEY (file_id, expense_id))`,
  `CREATE TABLE IF NOT EXISTS sheet_rows (key TEXT PRIMARY KEY, row_no INTEGER, date TEXT, category TEXT, description TEXT, method TEXT,
    amount REAL, usd REAL, notes TEXT, status TEXT NOT NULL, expense_id INTEGER, detail TEXT, seen_at TEXT, changed_at TEXT)`,
];
export const SHEET_ROUTES = ['reconcile'];
export const DEFAULT_SHEET = { id: '1YfeKeB9n28T6kBoKRzKE2nEKJToUdyYD6iErxDrTXT4', tab: 'سجل المصروفات والمدفوعات', catMap: {}, accMap: {} };
const LIVE = ['imported', 'linked', 'check', 'incomplete', 'unmapped', 'ignored'];

// the sheet's categories → the categories used here (the first one that exists)
const CAT_GUESS = {
  'قهوة': ['Bar Materials', 'Coffee beans'], 'الكترونيات': ['Bar/Kitchen Tools'], 'صيانة': ['Fix & Repair', 'Repairs & maintenance'],
  'ماء شرب': ['Bar Materials', 'Water'], 'مياه غازية': ['Bar Materials'], 'أكواب وتغليف': ['Ambalaj - Packaging', 'Cups & packaging'],
  'فواتير': ['Utilities Bills'], 'رواتب': ['Salaries'], 'مخبوزات وحلويات': ['Sweets Orders', 'Pastries & food supplies'],
  'مشتريات للبار': ['Bar Materials'], 'ضرائب': ['Taxes & Finance'], 'redbull': ['Bar Materials'],
  'مشتريات متنوعة للمقهى': ['Cleaning Materials', 'Cleaning supplies'], 'المشاور المالي': ['Recurring Services / Fees'],
  'مشروع الفطور': ['Breakfast Materials'], 'حليب ومشتقاته': ['Bar Materials', 'Milk & dairy'],
};
// lower case without accents; Arabic letters are kept whole (NFD would split the hamza off أ ئ ؤ)
export const fold = (s) => String(s || '').toLocaleLowerCase('tr').normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').replace(/ı/g, 'i').replace(/\s+/g, ' ').trim();
const CAT_GUESS_F = Object.fromEntries(Object.entries(CAT_GUESS).map(([k, v]) => [fold(k), v]));

/** CSV (RFC 4180, quotes and line breaks inside quotes). */
export function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; continue; }
    if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
export const money = (v) => { const t = String(v || '').replace(/[^\d.,-]/g, ''); if (!t) return null; const n = Number(t.replace(/,/g, '')); return Number.isFinite(n) && n !== 0 ? Math.round(n * 100) / 100 : null; };
export const isoDate = (v) => { const m = String(v || '').trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/); return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null; };

// month names (Levantine Arabic, Egyptian Arabic, English, Turkish) → 1..12
const MONTHS = [['كانون الثاني', 1], ['تشرين الثاني', 11], ['تشرين الأول', 10], ['تشرين الاول', 10], ['كانون الأول', 12], ['كانون الاول', 12],
  ['شباط', 2], ['آذار', 3], ['اذار', 3], ['نيسان', 4], ['أيار', 5], ['ايار', 5], ['حزيران', 6], ['تموز', 7], ['آب', 8], ['أيلول', 9], ['ايلول', 9],
  ['يناير', 1], ['فبراير', 2], ['مارس', 3], ['أبريل', 4], ['ابريل', 4], ['مايو', 5], ['يونيو', 6], ['يوليو', 7], ['أغسطس', 8], ['اغسطس', 8],
  ['سبتمبر', 9], ['أكتوبر', 10], ['اكتوبر', 10], ['نوفمبر', 11], ['ديسمبر', 12],
  ['january', 1], ['february', 2], ['march', 3], ['april', 4], ['may', 5], ['june', 6], ['july', 7], ['august', 8], ['september', 9], ['october', 10], ['november', 11], ['december', 12],
  ['ocak', 1], ['şubat', 2], ['subat', 2], ['mart', 3], ['nisan', 4], ['mayıs', 5], ['haziran', 6], ['temmuz', 7], ['ağustos', 8], ['eylül', 9], ['ekim', 10], ['kasım', 11], ['aralık', 12],
  ['jan', 1], ['feb', 2], ['mar', 3], ['apr', 4], ['jun', 6], ['jul', 7], ['aug', 8], ['sep', 9], ['sept', 9], ['oct', 10], ['nov', 11], ['dec', 12]];
const ARABIC_LETTER = '\u0600-\u06ff';
/** The first month named in a text, as YYYY-MM (the year written next to it, else `year`), or null. */
export function namedMonth(text, year) {
  const t = String(text || '').toLowerCase();
  let best = null;
  for (const [name, n] of MONTHS) {
    // a whole word (Arabic words may carry ل / ب / من in front: "لشهر", "بشهر")
    const re = new RegExp(`(^|[^a-z${ARABIC_LETTER}çğıöşü])(?:ل|ب)?${name.replace(/\s+/g, '\\s+')}(?![a-z${ARABIC_LETTER}çğıöşü])\\.?(?:\\s*[-/]?\\s*(\\d{4}))?`, 'i');
    const m = re.exec(t);
    if (m && (!best || m.index < best.at || (m.index === best.at && name.length > best.len))) best = { at: m.index, len: name.length, n, y: m[2] ? Number(m[2]) : year };
  }
  return best && best.y ? `${best.y}-${String(best.n).padStart(2, '0')}` : null;
}
/** A month heading row of the sheet ("شهر كانون الأول - 2026") → "2026-12", else null. */
export function sectionMonth(cell) {
  const t = String(cell || '').trim();
  if (/\d{1,2}[/.-]\d{1,2}[/.-]\d{4}/.test(t)) return null;
  const y = t.match(/(20\d\d)/);
  return y ? namedMonth(t, Number(y[1])) : null;
}
/** A sheet date: day/month/year, but month/day/year where the sheet writes it that way (a part above 12, or the month
 *  of the heading the row is under). A date that fits neither the heading's month way gives { unclear }. */
export function sheetDate(v, section) {
  const m = String(v || '').trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (!m) return { date: null };
  const [a, b, y] = [Number(m[1]), Number(m[2]), m[3]];
  const make = (mo, d) => (mo >= 1 && mo <= 12 && d >= 1 && d <= new Date(Date.UTC(Number(y), mo, 0)).getUTCDate() ? `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null);
  const dm = make(b, a), md = make(a, b); // day/month, month/day
  if (!dm || !md) return { date: dm || md };
  if (dm === md) return { date: dm };
  if (section) {
    if (dm.startsWith(section)) return { date: dm };
    if (md.startsWith(section)) return { date: md };
    return { date: null, unclear: `the date “${v}” is not in ${section} (the month heading it is under): write it as day/month/year` };
  }
  // no heading: the way that gives the date nearer to today
  const today = Date.now(), far = (x) => Math.abs(Date.parse(x + 'T12:00:00Z') - today);
  return { date: far(md) < far(dm) ? md : dm };
}

// salary rows: who was paid, an advance (سلفة) or a salary payment, and which month's salary it is
const fa = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f\u064b-\u0652]/g, '').replace(/ı/g, 'i')
  .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').trim();
// how staff names are written in Arabic in the sheet (Latin first name → Arabic spellings)
export const ARABIC_NAMES = { basel: ['باسل'], essa: ['عيسى', 'عيسي', 'عيسا'], eisa: ['عيسى', 'عيسي'], isa: ['عيسى'], jawad: ['جواد'], abrar: ['ابرار', 'أبرار'],
  tayeb: ['طيب', 'الطيب'], tayyeb: ['طيب', 'الطيب'], ahmed: ['احمد', 'أحمد'], ahmad: ['احمد', 'أحمد'], yaman: ['يمان'], mariam: ['مريم'], maryam: ['مريم'] };
export const isSalaryCategory = (label) => /رواتب|راتب|salar|maa[sş]/i.test(String(label || ''));
/** { user_id, employee, kind, salary_month } for a salary row of the sheet (null when it is not one). */
export function salaryInfo(r, people) {
  if (!isSalaryCategory(r.category) || !r.date) return null;
  const text = `${r.description || ''} ${r.notes || ''}`;
  const words = fa(text).split(/[^a-z0-9\u0600-\u06ff]+/).filter(Boolean).flatMap((w) => (w.length > 3 && /^[لب]/.test(w) ? [w, w.slice(1)] : [w]));
  const has = (n) => words.includes(fa(n));
  let hit = null;
  for (const p of people) {
    const first = fa(p.name).split(/\s+/)[0];
    const names = [fa(p.name), first, ...(ARABIC_NAMES[first] || []).map(fa)];
    if (fa(text).includes(fa(p.name)) || names.slice(1).some(has)) { if (hit && hit.id !== p.id) { hit = 'many'; break; } hit = p; }
  }
  const advance = /سلف|avans|advance/i.test(text);
  let employee = null;
  if (hit && hit !== 'many') employee = hit.name;
  else if (!hit) {
    // a name that is not in Team: "سلفة لمريم", "دفعة لراتب يمان", "Gönül Salary - of October"
    const m = text.match(/(?:سلفة|سلفه|راتب|لراتب)\s+(?:راتب\s+)?ل?([\u0600-\u06ff]{2,})/) || text.match(/^\s*([^\s\d-]{2,})\s+salary/i);
    if (m) employee = m[1].replace(/^ل(?=[\u0600-\u06ff]{3,})/, '').replace(/^راتب$/, '') || null;
  }
  const y = Number(r.date.slice(0, 4)), mo = Number(r.date.slice(5, 7));
  let month = namedMonth(text, y);
  if (month && month > r.date.slice(0, 7)) month = `${y - 1}${month.slice(4)}`; // "November" written in January = last year's
  // no month named: an advance or a salary payment is for the month before the one it was paid in (the owner's rule)
  if (!month) month = mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`;
  return { user_id: hit && hit !== 'many' ? hit.id : null, employee: employee ? employee.slice(0, 80) : null, kind: advance ? 'advance' : 'regular', salary_month: month };
}
export async function sha(s) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join(''); }

/** The index of the header row (the one with "التاريخ" / "تصنيف المصروف" / "Date"); rows after it are data.
 *  Asked with headers=0 so Google does not merge the first rows into one header row (that hid the first data row). */
export function headerIndex(csv) {
  const i = csv.findIndex((r) => r.some((c) => /^\s*(التاريخ|date|tarih)\s*$/i.test(String(c || ''))) || r.filter((c) => /تصنيف|البيان|طريقة الدفع|المبلغ/.test(String(c || ''))).length >= 2);
  return i >= 0 ? i : 0;
}

/** The columns of a sheet tab, found by their header names (a column added or deleted in the sheet moves the others):
 *  date, invoice no., category, description, payment method, then the TL and USD amounts (the two columns after the method,
 *  unnamed in the export) and notes. A header that cannot be read keeps the old layout. */
export function sheetColumns(header) {
  const hd = (header || []).map((c) => String(c || '').trim());
  const at = (re) => hd.findIndex((c) => re.test(c));
  const date = at(/^(التاريخ|date|tarih)$/i), cat = at(/تصنيف|category|kategori/i), desc = at(/البيان|description|açıklama/i),
    method = at(/طريقة الدفع|payment|ödeme/i), no = at(/رقم الفاتورة|invoice|fatura/i), notes = at(/ملاحظات|notes|not/i);
  if ([date, cat, desc, method].some((x) => x < 0)) return { date: 0, no: 1, cat: 2, desc: 3, method: 4, tl: 5, usd: 6, notes: 7, extra: 8 };
  const tlAt = at(/المبلغ.*(ليرة|tl|₺)|^(tl|₺|try)$/i), usdAt = at(/(دولار|usd|\$)/i);
  const tl = tlAt >= 0 ? tlAt : method + 1, usd = usdAt >= 0 ? usdAt : method + 2;
  const n = notes >= 0 ? notes : Math.max(tl, usd) + 1;
  return { date, no, cat, desc, method, tl, usd, notes: n, extra: Math.max(date, cat, desc, method, tl, usd, n, no) + 1 };
}
export function cellsOf(r, c) {
  const v = (i) => (i >= 0 ? String(r[i] || '').replace(/\s+/g, ' ').trim() : '');
  return { d: v(c.date), no: v(c.no), cat: v(c.cat), desc: v(c.desc), method: v(c.method), tl: v(c.tl), usd: v(c.usd), notes: v(c.notes),
    extra: r.slice(c.extra).map((x) => String(x || '').trim()).filter(Boolean).join(' · ') };
}

export async function fetchSheet(cfg) {
  const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(cfg.id)}/gviz/tq?tqx=out:csv&headers=0&sheet=${encodeURIComponent(cfg.tab)}`;
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (MariamCoffee expenses)' }, redirect: 'follow' });
  const text = await res.text();
  if (!res.ok || /^\s*<!doctype html|<html/i.test(text)) throw new Error('The sheet could not be read: share it “anyone with the link can view”, and check the tab name.');
  return parseCsv(text);
}

/** The rows of the sheet as costs (skipping the title row and the total row). */
export async function sheetRows(cfg) {
  const csv = await fetchSheet(cfg);
  const out = [], seen = new Map();
  const hi = headerIndex(csv);
  const cols = sheetColumns(csv[hi]);
  let section = null; // the month heading the rows are under ("شهر كانون الأول - 2026")
  csv.forEach((r, i) => {
    if (i <= hi) return; // title and header rows
    const { d, no, cat, desc, method, tl, usd, notes } = cellsOf(r, cols);
    if (!cat && !desc && !tl && !usd) { section = sectionMonth(d) || section; return; }
    if (/الإجمالي|total/i.test(d)) return;
    const { date, unclear } = sheetDate(d, section);
    out.push({ row_no: i + 1, rawDate: d, date, unclear, invoice_no: no, category: cat, description: desc, method, amount: money(tl), usd: money(usd), notes });
  });
  for (const r of out) {
    const base = await sha(JSON.stringify([r.rawDate, r.category, r.description, r.method, r.amount, r.usd, r.notes]));
    const n = (seen.get(base) || 0) + 1; seen.set(base, n); // two identical rows are two costs
    r.key = `${base}#${n}`;
  }
  return out;
}

export async function catalog(db) {
  return {
    cats: (await db.prepare('SELECT id, name FROM categories WHERE active = 1').all()).results,
    accs: (await db.prepare('SELECT id, name, type FROM money_accounts WHERE active = 1').all()).results,
  };
}
/** Category id for a sheet category: the owner's choice, else the first existing guess. */
export function catFor(cfg, cats, label) {
  const k = fold(label);
  if (cfg.catMap?.[k]) return Number(cfg.catMap[k]) || null;
  const exact = cats.find((c) => fold(c.name) === k);
  if (exact) return exact.id;
  for (const n of CAT_GUESS_F[k] || []) { const c = cats.find((x) => fold(x.name) === fold(n)); if (c) return c.id; }
  return null;
}
/** Account id for a payment method: the owner's choice, else by its words (CASH → cash, EMA GRUP → EMA - Ziraat …). */
export function accFor(cfg, accs, label) {
  const k = fold(label);
  if (!k) return null;
  if (cfg.accMap?.[k]) return Number(cfg.accMap[k]) || null;
  if (/^cash|nakit|نقد|كاش/.test(k)) { const c = accs.find((a) => a.type === 'cash' && /try|tl|cash/i.test(a.name)) || accs.find((a) => a.type === 'cash'); return c?.id || null; }
  const words = k.split(/[^a-z0-9؀-ۿ]+/).filter((w) => w.length >= 3 && !['bank', 'acc', 'account', 'hesap'].includes(w));
  // a whole word counts double: "isra" is the account "İsra - Kuveyt Türk", not "Loan from Israa"
  const score = (name) => { const n = fold(name), toks = n.split(/[^a-z0-9\u0600-\u06ff]+/); return words.reduce((t, w) => t + (toks.includes(w) ? 2 : n.includes(w) ? 1 : 0), 0); };
  const hits = accs.map((a) => ({ id: a.id, n: score(a.name) })).filter((x) => x.n).sort((a, b) => b.n - a.n);
  return hits.length && (hits.length === 1 || hits[0].n > hits[1].n) ? hits[0].id : null;
}

/** A row already brought in: its cost follows the date read now (December was once read as day/month) and, for a salary row,
 *  the employee, advance and salary month. A cost made for the row is updated; a cost it was linked to only gets what is empty
 *  (and its payment date, when that came from the row). */
async function fixKnown(db, k, r, sal, now, res) {
  const e = await db.prepare('SELECT id, date, paid_date, status, employee, employee_user_id, kind, salary_month, import_ref FROM expenses WHERE id = ? AND deleted = 0').bind(k.expense_id).first();
  if (!e) return;
  const own = e.import_ref === 'sheet:' + k.key;
  const set = {};
  if (k.date && k.date !== r.date) {
    if (own) { if (e.date !== r.date) set.date = r.date; if (e.paid_date === k.date) set.paid_date = r.date; }
    else {
      if (e.paid_date === k.date) set.paid_date = r.date;
      // a Drive invoice's cost took the row's date
      if (e.date === k.date && (await db.prepare(`SELECT 1 FROM invoices WHERE expense_id = ? AND raw LIKE '%"drive"%' LIMIT 1`).bind(e.id).first())) set.date = r.date;
    }
  }
  if (sal) {
    if (own) {
      if ((e.employee || null) !== sal.employee) set.employee = sal.employee;
      if ((e.employee_user_id || null) !== sal.user_id) set.employee_user_id = sal.user_id;
      if (e.kind !== sal.kind) set.kind = sal.kind;
      if ((e.salary_month || null) !== sal.salary_month) set.salary_month = sal.salary_month;
    } else if (!e.employee && !e.employee_user_id) {
      Object.assign(set, { employee: sal.employee, employee_user_id: sal.user_id, salary_month: e.salary_month || sal.salary_month });
      if (sal.kind === 'advance' && e.kind === 'regular') set.kind = 'advance';
    }
  }
  const keys = Object.keys(set);
  if (!keys.length) return;
  await db.prepare(`UPDATE expenses SET ${keys.map((x) => `${x} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).bind(...keys.map((x) => set[x]), now, e.id).run();
  if (set.date || set.paid_date) res.redated++;
  if (keys.some((x) => !['date', 'paid_date'].includes(x))) res.salaries++;
}

/** Read the sheet and bring the costs up to date. */
export async function syncSheet(env, h, opts = {}) {
  const db = env.DB;
  await db.batch(SHEET_SCHEMA.map((q) => db.prepare(q)));
  const cfg = { ...DEFAULT_SHEET, ...((await h.getSetting(db, 'expenseSheet')) || {}) };
  if (cfg.enabled === false) return { skipped: 'turned off' };
  // the new company's account (the owner asked for it): "MARIAM CO BANK ACC." in the sheet
  if (!(await db.prepare("SELECT id FROM money_accounts WHERE name = 'Mariam Co - Türkiye Finans'").first())) {
    await db.prepare("INSERT INTO money_accounts (name, type, active, created_at) VALUES ('Mariam Co - Türkiye Finans', 'bank', 1, ?)").bind(h.nowIso()).run().catch(() => {});
    const a = await db.prepare("SELECT id FROM money_accounts WHERE name = 'Mariam Co - Türkiye Finans'").first();
    if (a && !cfg.accMap?.[fold('MARIAM CO BANK ACC.')]) { cfg.accMap = { ...(cfg.accMap || {}), [fold('MARIAM CO BANK ACC.')]: a.id }; await h.setSetting(db, 'expenseSheet', cfg); }
  }
  const rows = await sheetRows(cfg);
  const { cats, accs } = await catalog(db);
  const known = new Map((await db.prepare('SELECT * FROM sheet_rows').all()).results.map((r) => [r.key, r]));
  const owner = await db.prepare("SELECT id FROM users WHERE (',' || roles || ',') LIKE '%,owner,%' ORDER BY id LIMIT 1").first();
  const now = h.nowIso();
  const res = { rows: rows.length, imported: 0, linked: 0, check: 0, incomplete: 0, unmapped: 0, removed: 0, redated: 0, salaries: 0 };
  const taken = new Set((await db.prepare("SELECT expense_id FROM sheet_rows WHERE expense_id IS NOT NULL AND status IN ('imported', 'linked')").all()).results.map((r) => r.expense_id));
  const save = (r, status, extra = {}) => db.prepare(`INSERT INTO sheet_rows (key, row_no, date, category, description, method, amount, usd, notes, status, expense_id, detail, seen_at, changed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET row_no = excluded.row_no, status = excluded.status, expense_id = excluded.expense_id,
    detail = excluded.detail, seen_at = excluded.seen_at, changed_at = CASE WHEN sheet_rows.status = excluded.status THEN sheet_rows.changed_at ELSE excluded.changed_at END`)
    .bind(r.key, r.row_no, r.date, r.category, r.description, r.method, r.amount, r.usd, r.notes, status, extra.expense_id ?? null, extra.detail ?? null, now, now).run();

  const people = (await db.prepare('SELECT id, name FROM users').all()).results;
  for (const r of rows) {
    const k = known.get(r.key);
    if (k && ['imported', 'linked', 'ignored'].includes(k.status)) {
      await db.prepare('UPDATE sheet_rows SET row_no = ?, date = coalesce(?, date), seen_at = ? WHERE key = ?').bind(r.row_no, r.date, now, r.key).run();
      if (k.expense_id && r.date) await fixKnown(db, k, r, salaryInfo(r, people), now, res);
      continue;
    }
    if (r.unclear) { await save(r, 'incomplete', { detail: r.unclear }); res.incomplete++; continue; }
    if (k && k.status === 'check' && !k.detail?.startsWith('Several')) { await db.prepare('UPDATE sheet_rows SET row_no = ?, seen_at = ? WHERE key = ?').bind(r.row_no, now, r.key).run(); res.check++; continue; }
    const missing = [!r.date && 'no date', !r.amount && (r.usd ? `only a USD amount ($${r.usd}): write the TL amount` : 'no amount'), !r.method && 'no payment method'].filter(Boolean);
    if (missing.length) { await save(r, 'incomplete', { detail: missing.join('; ') }); res.incomplete++; continue; }
    let cat = catFor(cfg, cats, r.category), acc = accFor(cfg, accs, r.method);
    // a category the owner set as a loan (e.g. "دين اسراء"): paid by that person, from her loan account
    const loan = cfg.loanCats?.[fold(r.category)];
    if (loan) { acc = Number(loan.account) || acc; cat = Number(loan.category) || cat; }
    if (!cat || !acc) { await save(r, 'unmapped', { detail: [!cat && `category “${r.category || '(empty)'}” is not linked to a category`, !acc && `payment “${r.method}” is not linked to an account`].filter(Boolean).join('; ') }); res.unmapped++; continue; }
    // the same cost already here (entered by hand, from the Notion import or from a Drive invoice)?
    const cands = (await db.prepare(`SELECT e.id, e.name, e.amount, e.date, e.status, e.import_ref, (SELECT i.raw FROM invoices i WHERE i.expense_id = e.id LIMIT 1) AS inv_raw
      FROM expenses e WHERE e.deleted = 0 AND (e.import_ref IS NULL OR e.import_ref NOT LIKE 'sheet:%') AND abs(e.amount - ?) <= 1
      AND (abs(julianday(coalesce(e.paid_date, e.date)) - julianday(?)) <= 3
        OR (e.status <> 'paid' AND julianday(?) - julianday(coalesce(e.due_date, e.date)) BETWEEN -10 AND 120))`).bind(r.amount, r.date, r.date).all()).results.filter((e) => !taken.has(e.id));
    if (cands.length === 1) {
      const e = cands[0];
      // a cost made earlier from a Drive invoice takes the sheet's category, account and date (the sheet is the reference)
      // a bill from the "to pay" tab: the sheet row is its payment
      if (e.status !== 'paid') await db.prepare("UPDATE expenses SET status = 'paid', paid_date = ?, account_id = ?, updated_at = ? WHERE id = ?").bind(r.date, acc, now, e.id).run();
      else if (/"drive"/.test(e.inv_raw || '')) await db.prepare("UPDATE expenses SET category_id = ?, account_id = ?, status = 'paid', paid_date = ?, date = ?, updated_at = ? WHERE id = ?").bind(cat, acc, r.date, r.date, now, e.id).run();
      taken.add(e.id);
      await save(r, 'linked', { expense_id: e.id, detail: `Already recorded: #${e.id} “${e.name}” (${e.amount} TL, ${e.date}).` }); res.linked++; continue;
    }
    if (cands.length > 1) { await save(r, 'check', { detail: `Several costs could be this row: ${cands.map((e) => `#${e.id} “${e.name}” ${e.amount} TL ${e.date}`).join('; ')}. Choose one, or make a new cost.` }); res.check++; continue; }
    const sal = salaryInfo(r, people);
    const ins = await db.prepare(`INSERT INTO expenses (name, category_id, amount, date, status, paid_date, account_id, reason, kind, import_ref, created_at, user_id, currency,
      employee, employee_user_id, salary_month) VALUES (?, ?, ?, ?, 'paid', ?, ?, ?, ?, ?, ?, ?, 'TRY', ?, ?, ?)`)
      .bind((r.description || r.category || 'Expense').slice(0, 160), cat, r.amount, r.date, r.date, acc,
        [`Expenses sheet row ${r.row_no}`, r.category, r.usd ? `$${r.usd}` : '', r.invoice_no ? `invoice ${r.invoice_no}` : '', r.notes].filter(Boolean).join(' · ').slice(0, 500),
        sal?.kind || 'regular', 'sheet:' + r.key, now, owner?.id || 0, sal?.employee ?? null, sal?.user_id ?? null, sal?.salary_month ?? null).run();
    taken.add(ins.meta.last_row_id);
    await save(r, 'imported', { expense_id: ins.meta.last_row_id }); res.imported++;
  }
  // rows gone from the sheet (deleted or edited): their own costs are deleted
  const current = new Set(rows.map((r) => r.key));
  // many rows leaving at once is the sheet being sorted, filtered or rebuilt, not rows deleted: nothing is deleted, the owner is told
  const gone = [...known.values()].filter((k) => !current.has(k.key) && LIVE.includes(k.status)).length;
  const guard = gone > 5 && !opts.force;
  if (guard) res.warning = `${gone} rows left the sheet at once: no cost was deleted. Check the sheet (sorted, filtered or rows moved?).`;
  for (const k of known.values()) {
    if (guard) break;
    if (current.has(k.key) || !LIVE.includes(k.status)) continue;
    if (k.status === 'imported' && k.expense_id) await db.prepare('UPDATE expenses SET deleted = 1, updated_at = ? WHERE id = ? AND import_ref = ?').bind(now, k.expense_id, 'sheet:' + k.key).run();
    await db.prepare("UPDATE sheet_rows SET status = 'removed', detail = ?, changed_at = ? WHERE key = ?").bind(k.status === 'imported' ? `Row no longer in the sheet: its cost #${k.expense_id} was deleted.` : 'Row no longer in the sheet.', now, k.key).run();
    res.removed++;
  }
  await h.setSetting(db, 'expenseSheetStatus', { at: now, ok: true, ...res });
  return res;
}


/** A sheet row's fix, from Reconciliation or the "To fix" tab: link to a cost, make a new cost, not a cost, or look again. */
export async function rowAction(env, h, me, key, b) {
  const db = env.DB;
  const cfg = { ...DEFAULT_SHEET, ...((await h.getSetting(db, 'expenseSheet')) || {}) };
  const row = await db.prepare('SELECT * FROM sheet_rows WHERE key = ?').bind(key).first();
  if (!row) h.fail(404, 'Row not found.');
  const now = h.nowIso();
  if (b.action === 'link') {
    const e = await db.prepare('SELECT id, name FROM expenses WHERE id = ? AND deleted = 0').bind(Number(b.expense_id)).first();
    if (!e) h.fail(404, 'That cost does not exist.');
    await db.prepare("UPDATE sheet_rows SET status = 'linked', expense_id = ?, detail = ?, changed_at = ? WHERE key = ?").bind(e.id, `Linked by ${me.name} to #${e.id} “${e.name}”.`, now, key).run();
  } else if (b.action === 'new') {
    await db.prepare("UPDATE sheet_rows SET status = 'check', detail = 'new', changed_at = ? WHERE key = ?").bind(now, key).run();
    // a new cost even though similar ones exist
    const { cats, accs } = await catalog(db);
    const cat = catFor(cfg, cats, row.category), acc = accFor(cfg, accs, row.method);
    if (!cat || !acc || !row.amount || !row.date) h.fail(400, 'The row is not complete or its category / payment is not linked yet.');
    const ins = await db.prepare(`INSERT INTO expenses (name, category_id, amount, date, status, paid_date, account_id, reason, kind, import_ref, created_at, user_id, currency)
      VALUES (?, ?, ?, ?, 'paid', ?, ?, ?, 'regular', ?, ?, ?, 'TRY')`).bind((row.description || row.category || 'Expense').slice(0, 160), cat, row.amount, row.date, row.date, acc,
      `Expenses sheet row ${row.row_no} · ${row.category || ''}`.slice(0, 500), 'sheet:' + key, now, me.id).run();
    await db.prepare("UPDATE sheet_rows SET status = 'imported', expense_id = ?, detail = ?, changed_at = ? WHERE key = ?").bind(ins.meta.last_row_id, `New cost made by ${me.name}.`, now, key).run();
  } else if (b.action === 'ignore') {
    await db.prepare("UPDATE sheet_rows SET status = 'ignored', detail = ?, changed_at = ? WHERE key = ?").bind(`Not a cost (marked by ${me.name}).`, now, key).run();
  } else if (b.action === 'reset') {
    await db.prepare("UPDATE sheet_rows SET status = 'unmapped', expense_id = NULL, detail = NULL, changed_at = ? WHERE key = ?").bind(now, key).run();
  } else h.fail(400, 'Unknown action.');
  await h.audit(db, me, 'reconcile.row', { key, action: b.action, expense: b.expense_id });
}

// ---------------------------------------------------------------- Accounting → Reconciliation
//   GET  /api/reconcile                      rows, costs without proof, proof without a cost, mappings
//   POST /api/reconcile/sync                 read the sheet now
//   PUT  /api/reconcile/settings             { id?, tab?, catMap?, accMap?, enabled? }
//   POST /api/reconcile/row/<key>            { action: 'link', expense_id } | { action: 'new' } | { action: 'ignore' } | { action: 'reset' }
export async function handleReconcile({ sub, request, env, me, h }) {
  const db = env.DB;
  h.need(me, 'accountant');
  await db.batch(SHEET_SCHEMA.map((q) => db.prepare(q)));
  const m = request.method;
  const parts = new URL(request.url).pathname.replace(/^\/management/, '').split('/').filter(Boolean);
  const cfg = { ...DEFAULT_SHEET, ...((await h.getSetting(db, 'expenseSheet')) || {}) };
  if (sub === 'sync' && m === 'POST') {
    try { return h.json({ ok: true, ...(await syncSheet(env, h)) }); } catch (e) { await h.setSetting(db, 'expenseSheetStatus', { at: h.nowIso(), ok: false, error: e.message }); h.fail(502, e.message); }
  }
  if (sub === 'settings' && m === 'PUT') {
    const b = await h.body(request);
    const next = { ...cfg };
    if (b.sheet) { const id = String(b.sheet).match(/\/d\/([\w-]{20,})/)?.[1] || String(b.sheet).match(/^[\w-]{20,}$/)?.[0]; if (!id) h.fail(400, 'Paste the sheet link.'); next.id = id; }
    if (b.tab) next.tab = h.str(b.tab, 100);
    if (b.catMap) next.catMap = Object.fromEntries(Object.entries(b.catMap).map(([k, v]) => [fold(k), Number(v) || 0]));
    if (b.accMap) next.accMap = Object.fromEntries(Object.entries(b.accMap).map(([k, v]) => [fold(k), Number(v) || 0]));
    if ('enabled' in b) next.enabled = b.enabled !== false;
    // mappings changed: rows waiting for them are looked at again on the next sync
    await db.prepare("UPDATE sheet_rows SET status = 'unmapped' WHERE status = 'unmapped'").run();
    await h.setSetting(db, 'expenseSheet', next);
    await h.audit(db, me, 'reconcile.settings', { tab: next.tab, cats: Object.keys(next.catMap || {}).length, accs: Object.keys(next.accMap || {}).length });
    let sync = null;
    try { sync = await syncSheet(env, h); } catch (e) { sync = { error: e.message }; }
    return h.json({ ok: true, sync });
  }
  if (sub === 'row' && m === 'POST') {
    await rowAction(env, h, me, decodeURIComponent(parts[3] || ''), await h.body(request));
    return h.json({ ok: true });
  }
  if (sub === 'doc' && m === 'POST') {
    const b = await h.body(request);
    const { attachToCost } = await import('./driveInvoices.js');
    const r = await attachToCost(env, h, me, decodeURIComponent(parts[3] || ''), b.expense_id);
    await h.audit(db, me, 'reconcile.doc', { file: parts[3], expense: b.expense_id });
    return h.json(r);
  }
  if (m !== 'GET') h.fail(405, 'Not allowed.');
  const { cats, accs } = await catalog(db);
  const rows = (await db.prepare(`SELECT s.*, e.name AS e_name, e.amount AS e_amount, e.date AS e_date, e.deleted AS e_deleted,
      (SELECT COUNT(*) FROM invoices i WHERE i.expense_id = s.expense_id) AS invoices,
      ((SELECT COUNT(*) FROM drive_files d WHERE d.expense_id = s.expense_id AND d.status IN ('saved', 'saved_unpaid', 'matched'))
        + (SELECT COUNT(*) FROM doc_links l WHERE l.expense_id = s.expense_id)) AS docs
    FROM sheet_rows s LEFT JOIN expenses e ON e.id = s.expense_id ORDER BY s.date DESC, s.row_no DESC`).all().catch(() => ({ results: [] }))).results;
  const docs = (await db.prepare(`SELECT file_id, name, folder, link, status, detail, supplier, total, invoice_date, expense_id FROM drive_files
    WHERE status IN ('no_cost', 'unclear', 'error') ORDER BY invoice_date DESC`).all().catch(() => ({ results: [] }))).results;
  const labels = (field) => [...new Set(rows.map((r) => r[field]).filter(Boolean))].sort();
  return h.json({
    sheet: { id: cfg.id, tab: cfg.tab, enabled: cfg.enabled !== false, link: `https://docs.google.com/spreadsheets/d/${cfg.id}/edit` },
    status: await h.getSetting(db, 'expenseSheetStatus'),
    categories: cats, accounts: accs,
    catMap: labels('category').map((l) => ({ label: l, id: catFor(cfg, cats, l), chosen: !!cfg.catMap?.[fold(l)] })),
    accMap: labels('method').map((l) => ({ label: l, id: accFor(cfg, accs, l), chosen: !!cfg.accMap?.[fold(l)] })),
    rows, docs, drive: !!(await h.getSetting(db, 'driveConfig'))?.folderId,
  });
}
