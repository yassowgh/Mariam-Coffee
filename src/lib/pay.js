// How pay is worked out from the timesheets (the same on the Salaries page, "My hours & pay" and the P&L estimate).
//   monthly staff: hourly rate = monthly salary ÷ 270 (30 days × 9 h; set by the owner, Dec 2026).
//                  Pay = (hours worked + 4 paid days off a month × 9 h) × hourly rate. In a period shorter than
//                  a month, the paid days off count for the share of the month it covers (up to today), and
//                  only from the person's start date (set in Team) in the month they joined.
//   hourly staff:  hours worked × hourly rate.
//   a shift with no clock-out (after 16 hours) counts 9 hours, but ends by 1:00 at night; one with no clock-in
//   starts 9 hours before the clock-out, but not before 9:30 in the morning.
export const DAY_H = 9, MONTH_DAYS = 30, OFF_DAYS = 4, NO_OUT_H = 9, STALE_H = 16;
export const MONTH_HOURS = 270; // 30 days × 9 h: 26 working days + 4 paid days off pay the full salary

const daysIn = (m) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0)).getUTCDate(); };
const addDay = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);

export function hourRate(p) {
  if (p?.pay_type === 'monthly') return (Number(p.monthly_salary) || 0) / MONTH_HOURS;
  return Number(p?.rate) || 0;
}

/** Pay for one 9-hour day. */
export const dailyRate = (p) => hourRate(p) * DAY_H;

// Türkiye time (UTC+3, no summer time): the café's day
const TZ_MS = 3 * 3600e3;
/** No clock-out: 9 h after the clock-in, but not later than 1:00 the next night (the café closes). */
export function assumedOut(inIso) {
  const t = Date.parse(inIso);
  const day = new Date(t + TZ_MS).toISOString().slice(0, 10);
  const cap = Date.parse(day + 'T01:00:00Z') + 86400e3 - TZ_MS; // 01:00 local, the day after the clock-in
  return Math.max(t, Math.min(t + NO_OUT_H * 3600e3, cap));
}
/** No clock-in: 9 h before the clock-out, but not earlier than 9:30 that day (the café opens). */
export function assumedIn(outIso) {
  const t = Date.parse(outIso);
  const local = new Date(t + TZ_MS);
  // an exit just after midnight belongs to the day before
  const day = new Date(t + TZ_MS - (local.getUTCHours() < 5 ? 86400e3 : 0)).toISOString().slice(0, 10);
  const open = Date.parse(day + 'T09:30:00Z') - TZ_MS;
  return Math.min(t, Math.max(t - NO_OUT_H * 3600e3, open));
}

/** Hours of one clock record: its length; with no clock-out (after 16 hours) up to 9 h, ending by 1:00 at night (null while still open). */
export function recordHours(a, now = Date.now()) {
  if (a.out_at) return { hours: (Date.parse(a.out_at) - Date.parse(a.in_at)) / 3600e3, assumed: false };
  if (now - Date.parse(a.in_at) > STALE_H * 3600e3) return { hours: (assumedOut(a.in_at) - Date.parse(a.in_at)) / 3600e3, assumed: true };
  return { hours: 0, assumed: false, open: true };
}

/** The paid days off (in hours) of a monthly person for the days from..to (dates, inclusive; not after today). */
export function paidOffHours(p, from, to, today) {
  if (p?.pay_type !== 'monthly') return 0;
  if (p.start_date && from < p.start_date) from = p.start_date; // joined during the period: days off from the start date
  const end = to > today ? today : to;
  if (end < from) return 0;
  let h = 0;
  for (let d = from; d <= end;) {
    const m = d.slice(0, 7), dim = daysIn(m);
    const monthEnd = `${m}-${String(dim).padStart(2, '0')}`;
    const last = monthEnd < end ? monthEnd : end;
    const days = Number(last.slice(8, 10)) - Number(d.slice(8, 10)) + 1;
    h += OFF_DAYS * DAY_H * (days / dim);
    d = addDay(last, 1);
  }
  return h;
}

/** { rate, worked, off, paidHours, gross } for a person, the hours worked in from..to, and today. */
export function payFor(p, worked, from, to, today) {
  const rate = hourRate(p);
  const off = paidOffHours(p, from, to, today);
  const paidHours = worked + off;
  const paid = p?.pay_type === 'monthly' || p?.pay_type === 'hourly';
  return { rate, daily: rate * DAY_H, worked, off, offDays: off / DAY_H, offPay: paid ? off * rate : null, workedPay: paid ? worked * rate : null, paidHours, gross: paid ? paidHours * rate : null };
}

/** The pay a person had in a month: the latest change (pay_history) from that month or before, else their pay now. */
export function payInMonth(p, history, month) {
  const h = (history || []).filter((x) => x.user_id === p.id && x.month <= month).sort((a, b) => (a.month < b.month ? 1 : -1))[0];
  return h ? { ...p, pay_type: h.pay_type, monthly_salary: h.monthly_salary ?? p.monthly_salary, rate: h.rate ?? p.rate, fromMonth: h.month } : p;
}

/** Pay for from..to when it spans months (each month at its own pay): hoursByMonth { 'YYYY-MM': hours }. */
export function payForRange(p, history, hoursByMonth, from, to, today) {
  const out = { worked: 0, off: 0, workedPay: 0, offPay: 0, gross: 0, paid: false };
  for (let m = from.slice(0, 7); m <= to.slice(0, 7);) {
    const pm = payInMonth(p, history, m);
    const [y, mo] = m.split('-').map(Number);
    const mEnd = `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`;
    const r = payFor(pm, hoursByMonth[m] || 0, from > m + '-01' ? from : m + '-01', to < mEnd ? to : mEnd, today);
    out.worked += r.worked; out.off += r.off;
    if (r.gross != null) { out.paid = true; out.workedPay += r.workedPay; out.offPay += r.offPay; out.gross += r.gross; }
    out.rate = r.rate; out.daily = r.daily; out.pay = pm;
    m = new Date(Date.UTC(y, mo, 1)).toISOString().slice(0, 7);
  }
  out.offDays = out.off / DAY_H; out.paidHours = out.worked + out.off;
  if (!out.paid) { out.gross = null; out.workedPay = null; out.offPay = null; }
  return out;
}
