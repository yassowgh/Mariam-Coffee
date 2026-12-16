// TEMPORARY (removed after use): November 2026 salaries from the timesheets (the same rule as the Salaries page).
import { payFor, recordHours } from '../src/lib/pay.js';
export async function tmpOps(request, env) {
  const db = env.DB;
  const from = '2026-11-01', to = '2026-11-30';
  const people = (await db.prepare('SELECT id, name, active, rate, pay_type, monthly_salary FROM users').all()).results;
  const att = (await db.prepare("SELECT user_id, in_at, out_at FROM attendance WHERE in_at >= '2026-10-31T21:00:00Z' AND in_at < '2026-11-30T21:00:00Z'").all()).results;
  const pays = (await db.prepare(`SELECT e.id, e.name, e.amount, e.fees, e.date, e.status, e.kind, e.employee, e.employee_user_id FROM expenses e JOIN categories c ON c.id = e.category_id
    WHERE e.deleted = 0 AND e.date >= ? AND e.date <= ? AND (e.kind = 'advance' OR e.employee_user_id IS NOT NULL OR (e.employee IS NOT NULL AND e.employee <> '') OR c.name LIKE 'Salar%')`).bind(from, to).all()).results;
  const now = Date.now();
  const out = [];
  for (const p of people) {
    const recs = att.filter((a) => a.user_id === p.id);
    if (!p.pay_type && !recs.length) continue;
    let hours = 0, missing = 0; const days = new Set();
    for (const a of recs) { const h = recordHours(a, now); hours += h.hours; if (h.assumed) missing++; days.add(new Date(Date.parse(a.in_at) + 3 * 3600e3).toISOString().slice(0, 10)); }
    const pay = payFor(p, hours, from, to, '2026-12-16');
    const first = (p.name || '').toLowerCase().split(' ')[0];
    const mine = pays.filter((x) => x.employee_user_id === p.id || (!x.employee_user_id && (x.employee || '').toLowerCase().includes(first)) || (!x.employee_user_id && !x.employee && (x.name || '').toLowerCase().includes(first)));
    out.push({ id: p.id, name: p.name, pay_type: p.pay_type, monthly: p.monthly_salary, rate: p.rate, days: days.size, hours, missing, ...pay,
      paid: mine.filter((x) => x.status === 'paid').map((x) => ({ id: x.id, name: x.name, amount: x.amount + (x.fees || 0), date: x.date, kind: x.kind })) });
  }
  return { out };
}
