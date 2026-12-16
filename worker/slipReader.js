// Built-in reader for bank payment slips (dekont), bill payments and tax receipts in text PDFs: no AI needed.
// Turkish banks print the same labels, so the amount, date, payee and payer are found by their labels.
// Returns an invoice object like the AI reader's (doc_type 'payment', no lines), or null when it is not sure.

/** The text inside a PDF ('' for a scanned PDF, which has only a picture). The PDF library loads only when needed. */
export async function pdfToText(bytes) {
  try {
    const { extractText, getDocumentProxy } = await import('unpdf');
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const { text } = await extractText(pdf, { mergePages: true });
    return String(text || '');
  } catch { return ''; }
}

/** "16.924,87" / "6,916.82" / "-1000" / "#6.535,21#" → number */
export function trNumber(s) {
  let t = String(s || '').replace(/[^\d.,-]/g, '').replace(/^-/, '');
  if (!t) return null;
  const lc = t.lastIndexOf(','), ld = t.lastIndexOf('.');
  if (lc > -1 && ld > -1) t = lc > ld ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  else if (lc > -1) t = /,\d{1,2}$/.test(t) ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  else if (ld > -1 && !/\.\d{1,2}$/.test(t)) t = t.replace(/\./g, '');
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

const BANKS = [
  [/ziraat ?bank|ziraatbank\.com/i, 'Ziraat Bankası'], [/kuveyt ?t[üu]rk/i, 'Kuveyt Türk'], [/t[üu]rkiye ?finans|turkiyefinans\.com/i, 'Türkiye Finans'],
  [/yap[ıi] ?(ve )?kredi/i, 'Yapı Kredi'], [/garanti/i, 'Garanti BBVA'], [/i[sş] ?bank|isbank\.com/i, 'İş Bankası'], [/akbank/i, 'Akbank'],
  [/vak[ıi]f/i, 'VakıfBank'], [/halkbank/i, 'Halkbank'], [/qnb|finansbank/i, 'QNB'], [/enpara/i, 'Enpara'], [/albaraka/i, 'Albaraka'],
];
const clean = (s) => String(s || '').replace(/\s+/g, ' ').replace(/[,;:]\s*$/, '').trim();
const first = (text, res) => { for (const re of res) { const m = text.match(re); if (m && clean(m[1])) return clean(m[1]); } return null; };

function dateOf(text) {
  // Türkiye Finans prints month/day/year with AM/PM
  let m = text.match(/(?:Düzenleme Tarihi|Issue Date)\s*:\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s+\d{1,2}:\d{2}(?::\d{2})?\s*[AP]M/i);
  if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  for (const re of [/(?:Belge Tarihi|İŞLEM TARİHİ|İşlem Tarihi|Ödeme Tarihi[^\d]*|Düzenleme Tarihi|VALÖR|Tarih)\s*:?\s*(\d{1,2})[./-](\d{1,2})[./-](\d{4})/i, /\b(\d{1,2})[./-](\d{1,2})[./-](20\d{2})\b/]) {
    m = text.match(re);
    if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  return null;
}

function amountOf(text) {
  const tries = [
    /#\s*([\d.,]+)\s*#/, // tax office receipt
    /G[İI]DEN (?:FAST|EFT|HAVALE)[^:]*TUTARI\s*:\s*-?\s*([\d.,]+)/i,
    /İşlem Tutarı\s*:\s*([\d.,]+)/i,
    /Fatura Tutarı\s*:\s*([\d.,]+)/i,
    /\bTutar\s*:\s*([\d][\d.,]*)/i,
    /TOPLAM \(TOTAL\) \(TL\)\s*([\d.,]+)/i,
  ];
  for (const re of tries) { const m = text.match(re); const n = m && trNumber(m[1]); if (n) return n; }
  return null;
}

// Turkish bank slips print the amount in words too ("Yalnız YüzKırkSekizBinBeşYüz TL"): a check on the figure,
// which a photo can misread (148.500 read as 48.500).
const ONES = { bir: 1, iki: 2, uc: 3, dort: 4, bes: 5, alti: 6, yedi: 7, sekiz: 8, dokuz: 9 };
const TENS = { on: 10, yirmi: 20, otuz: 30, kirk: 40, elli: 50, altmis: 60, yetmis: 70, seksen: 80, doksan: 90 };
export function wordsAmount(text) {
  const m = String(text || '').match(/yaln[ıiIİ]z\s*([a-zçğıöşüA-ZÇĞİÖŞÜ\s]+?)\s*(?:tl|türk lirası|turk lirasi|lira)\b/i);
  if (!m) return null;
  const w = m[1].toLocaleLowerCase('tr').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i').replace(/\s+/g, '');
  const words = [...Object.keys(ONES), ...Object.keys(TENS), 'yuz', 'bin', 'milyon'].sort((a, b) => b.length - a.length);
  let total = 0, group = 0, num = 0, i = 0, any = false;
  while (i < w.length) {
    const k = words.find((x) => w.startsWith(x, i));
    if (!k) break; // kuruş or something else: stop
    i += k.length; any = true;
    if (ONES[k]) num += ONES[k];
    else if (TENS[k]) num += TENS[k];
    else if (k === 'yuz') { group += (num || 1) * 100; num = 0; }
    else if (k === 'bin') { total += ((group + num) || 1) * 1000; group = 0; num = 0; }
    else if (k === 'milyon') { total += ((group + num) || 1) * 1e6; group = 0; num = 0; }
  }
  const v = total + group + num;
  return any && v > 0 ? v : null;
}

export function parseSlip(text) {
  const t = String(text || '');
  if (t.replace(/\s/g, '').length < 80) return null;
  const tax = /VERG[İI] DA[İI]RES[İI] ÖDEME ALINDISI|TAX OFFICE PAYMENT RECEIPT/i.test(t);
  const slip = tax || /e-?Dekont|\bDEKONT\b|FAST G[ÖO]NDER|HESAPTAN FAST|Para Transferi|Havale|\bEFT\b|FATURA TAHS[İI]LATI|Fatura Ödemesi/i.test(t);
  if (!slip) return null;
  let total = amountOf(t);
  const date = dateOf(t);
  const inWords = wordsAmount(t);
  if (inWords && (!total || Math.floor(total) !== inWords)) total = inWords + (total ? Math.round((total % 1) * 100) / 100 : 0);
  if (!total || !date) return null;
  let supplier, payer, desc = null;
  if (tax) {
    const office = first(t, [/Vergi Dairesi \(Tax Office\)\s*:\s*[\d\s-]*([^\n]+?VERG[İI] DA[İI]RES[İI])/i]) || 'Vergi Dairesi';
    const kind = first(t, [/\d{4}-([A-ZÇĞİÖŞÜ ]+?)\s+[\d.,]/]);
    supplier = office;
    desc = `Tax payment${kind ? ' · ' + kind : ''}`;
    // the company that paid: the first line with a company word that is not the tax office
    payer = t.split('\n').map(clean).find((l) => /(LİMİTED|LTD|ŞİRKET|SANAY[İI]|GIDA|KAHVE|A\.Ş\.)/.test(l) && !/VERG[İI]|TAX|\(|:/.test(l)) || null;
  } else {
    supplier = first(t, [
      /Kurum Adı\s*:\s*([^\n]+)/i, // bill payment: the company (electricity, gas, water)
      /ALICI ADI\s*:\s*([^\n]+?)(?:\s{2,}|\s+ALICI|\n|$)/i,
      /\bAlıcı\s*:\s*([^\n]+?)(?:\s+Alıcı Hesap|\s+Gönderilen|\n|$)/i,
      /\bALICI\s*\n\s*İsim\s*:\s*([^\n]+(?:\n(?!\s*IBAN)[^\n:]+)?)/i,
      /Alıcı\s*:\s*([^\n]+)/i,
    ]);
    payer = first(t, [/Gönderen Kişi\s*:\s*([^\n]+)/i, /GÖNDEREN ADI\s*:\s*([^\n]+?)(?:\s{2,}|ÖDEMEN|\n|$)/i, /Gönderen\s*:\s*([^\n,]+?)(?:\s{2,}|\n|,|$)/i,
      /(?:GÖNDEREN|ÖDEYEN)\s*\n\s*İsim\s*:\s*([^\n]+)/i, /Sayın\s+([^\n]+)/i]);
    desc = first(t, [/Açıklama\s*:\s*([^\n]+)/i, /^\s*([^\n:]*(?:için|ödeme|odeme|payment)[^\n:]*)$/im]);
  }
  if (!supplier) return null;
  // the paying bank: the slip's own bank, not the receiving bank named in "Alıcı Banka / Alan Banka / Karşı Banka"
  const own = t.split('\n').filter((l) => !/(ALICI|Alan|Karşı|Karsi)\s*BANKA/i.test(l)).join('\n');
  const bank = BANKS.find(([re]) => re.test(own.slice(-900)))?.[1] || BANKS.find(([re]) => re.test(own))?.[1] || null;
  const paid_from = [bank, payer].filter(Boolean).join(' · ') || null;
  return {
    doc_type: 'payment', supplier: supplier.slice(0, 160), invoice_no: first(t, [/(?:İşlem Ref|Referans No|İŞLEM REF|Belge No|Fast Sorgu No)\s*:\s*([\w-]+)/i]) || '',
    date, currency: 'TRY', subtotal: 0, tax: 0, total, lines: [], paid_from: paid_from?.slice(0, 160) || null,
    description: desc ? desc.slice(0, 200) : null, lang: 'tr', notes: 'Read by the built-in slip reader (no AI).', category: tax ? 'Taxes & Finance' : null,
  };
}
