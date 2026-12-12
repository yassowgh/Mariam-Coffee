// Salaries as a cost, estimated every day from the timesheets (before the month is closed in Salaries):
//   hourly staff:  hours worked × hourly rate; a shift with no clock-out (older than 16 h) counts as 8 hours
//   monthly staff: the same, at the monthly salary ÷ 234 hours (a monthly salary is for 26 days × 9 hours)
// "extra" is what is not in the costs yet: the estimate minus the salary costs already recorded for the month
// (0 once the month is closed: closing makes the salary bills).
const STALE_H = 16, ASSUMED_H = 8, MONTH_HOURS = 26 * 9;
const daysIn = (m) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0)).getUTCDate(); };
const nextMonth = (m) => { const [y, mo] = m.split('-').map(Number); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`; };

export async function salaryEstimate(db, h, month) {
  const first = month + '-01', next = nextMonth(month) + '-01';
  const fromIso = h.localToIso(first, '00:00'), toIso = h.localToIso(next, '00:00');
  const today = h.localParts ? h.localParts().date : new Date().toISOString().slice(0, 10);
  const share = today >= next ? 1 : today < first ? 0 : Number(today.slice(8, 10)) / daysIn(month);
  const [people, rec, recorded, closed] = await Promise.all([
    db.prepare('SELECT id, name, active, rate, pay_type, monthly_salary FROM users').all(),
    db.prepare('SELECT user_id, in_at, out_at FROM attendance WHERE in_at >= ? AND in_at < ?').bind(fromIso, toIso).all(),
    db.prepare(`SELECT COALESCE(SUM(e.amount + COALESCE(e.fees, 0)), 0) AS t FROM expenses e JOIN categories c ON c.id = e.category_id
      WHERE e.deleted = 0 AND c.name LIKE 'Salar%' AND e.kind <> 'loan_repayment' AND e.date >= ? AND e.date < ?`).bind(first, next).first(),
    db.prepare('SELECT month FROM payroll WHERE month = ?').bind(month).first().catch(() => null),
  ]);
  const now = Date.now();
  const rows = new Map();
  for (const a of rec.results) {
    const r = rows.get(a.user_id) || { hours: 0, assumed: 0 };
    if (a.out_at) r.hours += (Date.parse(a.out_at) - Date.parse(a.in_at)) / 3600000;
    else if (now - Date.parse(a.in_at) > STALE_H * 3600000) { r.hours += ASSUMED_H; r.assumed++; }
    rows.set(a.user_id, r);
  }
  let hourly = 0, monthly = 0, assumed = 0, hours = 0;
  const list = [];
  for (const p of people.results) {
    const r = rows.get(p.id) || { hours: 0, assumed: 0 };
    let gross = 0;
    if (p.pay_type === 'hourly') { gross = r.hours * (p.rate || 0); hourly += gross; }
    else if (p.pay_type === 'monthly') { gross = r.hours * (p.monthly_salary || 0) / MONTH_HOURS; monthly += gross; }
    else continue;
    hours += r.hours; assumed += r.assumed;
    list.push({ id: p.id, name: p.name, pay_type: p.pay_type, hours: Math.round(r.hours * 10) / 10, assumedShifts: r.assumed, gross: Math.round(gross) });
  }
  const estimate = Math.round(hourly + monthly);
  const rec_ = Math.round(recorded?.t || 0);
  return { month, estimate, recorded: rec_, extra: closed ? 0 : Math.max(0, estimate - rec_), closed: !!closed, hourly: Math.round(hourly), monthly: Math.round(monthly), hours: Math.round(hours), assumedShifts: assumed, share, people: list };
}
