// How pay is worked out from the timesheets (the same on the Salaries page, "My hours & pay" and the P&L estimate).
//   monthly staff: hourly rate = monthly salary ÷ 360 (set by the owner, Dec 2026).
//                  Pay = (hours worked + 4 paid days off a month × 9 h) × hourly rate. In a period shorter than
//                  a month, the paid days off count for the share of the month it covers (up to today), and
//                  only from the person's start date (set in Team) in the month they joined.
//   hourly staff:  hours worked × hourly rate.
//   a shift with no clock-out (after 16 hours) counts 9 hours.
export const DAY_H = 9, MONTH_DAYS = 30, OFF_DAYS = 4, NO_OUT_H = 9, STALE_H = 16;
export const MONTH_HOURS = 360; // the monthly salary is divided by 360 to get the hourly rate

const daysIn = (m) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0)).getUTCDate(); };
const addDay = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);

export function hourRate(p) {
  if (p?.pay_type === 'monthly') return (Number(p.monthly_salary) || 0) / MONTH_HOURS;
  return Number(p?.rate) || 0;
}

/** Pay for one 9-hour day. */
export const dailyRate = (p) => hourRate(p) * DAY_H;

/** Hours of one clock record: its length, or 9 h when the clock-out is missing for more than 16 hours (null while still open). */
export function recordHours(a, now = Date.now()) {
  if (a.out_at) return { hours: (Date.parse(a.out_at) - Date.parse(a.in_at)) / 3600e3, assumed: false };
  if (now - Date.parse(a.in_at) > STALE_H * 3600e3) return { hours: NO_OUT_H, assumed: true };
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
