import { useEffect, useMemo, useState } from 'react';
import { api, hoursFmt, toLocal, todayLocal } from '../lib/api.js';
import { longDate, money2 } from '../format.js';
import { DAY_H, MONTH_HOURS, NO_OUT_H, OFF_DAYS, payFor, recordHours } from '../lib/pay.js';

// Team → My hours & pay: each person sees their own clock-ins and clock-outs and the pay they earned for a period
// they choose (the same rule as the Salaries page, lib/pay.js).
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
const monthEnd = (m) => { const [y, mo] = m.split('-').map(Number); return `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`; };
const prevMonth = (m) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo - 2, 1)).toISOString().slice(0, 7); };

export default function MyPay({ user }) {
  const today = todayLocal();
  const presets = [
    ['This month', today.slice(0, 8) + '01', today],
    ['Last month', prevMonth(today.slice(0, 7)) + '-01', monthEnd(prevMonth(today.slice(0, 7)))],
    ['Last 7 days', addDays(today, -6), today],
    ['Last 14 days', addDays(today, -13), today],
  ];
  const [range, setRange] = useState({ from: presets[0][1], to: presets[0][2] });
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => { setD(null); setErr(''); api(`my-pay?from=${range.from}&to=${range.to}`).then(setD).catch((e) => setErr(e.message)); }, [range.from, range.to]);

  const sum = useMemo(() => {
    if (!d) return null;
    const now = Date.parse(d.now);
    const rows = d.records.map((a) => ({ ...a, ...recordHours(a, now) }));
    const worked = rows.reduce((t, r) => t + r.hours, 0);
    const days = new Set(rows.filter((r) => !r.open).map((r) => toLocal(r.in_at).date)).size;
    return { rows, worked, days, assumed: rows.filter((r) => r.assumed).length, ...payFor(d.pay, worked, d.from, d.to, d.today) };
  }, [d]);

  const p = d?.pay;
  return (
    <div className="stack">
      <div className="card">
        <div className="card-head"><div><h2>My hours & pay</h2><p>Your clock-ins and clock-outs, and the pay they earn for the dates you choose. Something wrong? Ask a manager to correct it.</p></div></div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div className="seg" role="group" aria-label="Period">
            {presets.map(([l, f, t]) => <button key={l} aria-pressed={range.from === f && range.to === t} onClick={() => setRange({ from: f, to: t })}>{l}</button>)}
          </div>
          <label className="field"><span>From</span><input type="date" value={range.from} max={range.to} onChange={(e) => e.target.value && setRange({ ...range, from: e.target.value })} /></label>
          <label className="field"><span>To</span><input type="date" value={range.to} min={range.from} onChange={(e) => e.target.value && setRange({ ...range, to: e.target.value })} /></label>
        </div>
        {err && <div className="banner bad" style={{ marginTop: 8 }}><span>{err}</span></div>}
      </div>

      {!d ? !err && <div className="card"><p className="muted" style={{ margin: 0 }}>Loading…</p></div> : (
        <>
          <div className="kpis">
            <div className="card kpi"><div className="label">Hours worked</div><div className="value">{hoursFmt(sum.worked)}</div><div className="muted" style={{ fontSize: 12.5 }}>{sum.days} day{sum.days === 1 ? '' : 's'}{sum.assumed ? ` · ${sum.assumed} without clock-out (${NO_OUT_H} h each)` : ''}</div></div>
            {p.pay_type === 'monthly' && <div className="card kpi"><div className="label">Paid days off</div><div className="value">{hoursFmt(sum.off)}</div><div className="muted" style={{ fontSize: 12.5 }}>{OFF_DAYS} days × {DAY_H} h a month, for the part of the month chosen</div></div>}
            <div className="card kpi"><div className="label">Hourly rate</div><div className="value">{p.pay_type ? money2(sum.rate) : '–'}</div><div className="muted" style={{ fontSize: 12.5 }}>{p.pay_type === 'monthly' ? `${money2(p.monthly_salary)} a month ÷ ${MONTH_HOURS} h (30 days × ${DAY_H} h)` : p.pay_type === 'hourly' ? 'per hour' : 'not set yet: ask a manager'}</div></div>
            <div className="card kpi"><div className="label">Pay earned</div><div className="value">{sum.gross == null ? '–' : money2(sum.gross)}</div><div className="muted" style={{ fontSize: 12.5 }}>{sum.gross == null ? '' : `${hoursFmt(sum.paidHours)} × ${money2(sum.rate)}`} · before advances and payments</div></div>
          </div>

          <div className="card">
            <h3 style={{ marginTop: 0 }}>Clock-ins {longDate(d.from)} – {longDate(d.to)}</h3>
            {!sum.rows.length ? <p className="muted" style={{ margin: 0 }}>No clock-ins in these dates.</p> : (
              <div className="table-wrap"><table>
                <thead><tr><th>Date</th><th>In</th><th>Out</th><th className="r">Hours</th><th>Note</th></tr></thead>
                <tbody>{sum.rows.map((r) => (
                  <tr key={r.id}>
                    <td>{longDate(toLocal(r.in_at).date)}</td>
                    <td>{toLocal(r.in_at).time}</td>
                    <td>{r.out_at ? toLocal(r.out_at).time : r.open ? <span className="pill">working now</span> : <span className="down">missing</span>}</td>
                    <td className="r num">{r.open ? '–' : hoursFmt(r.hours)}{r.assumed ? ' (assumed)' : ''}</td>
                    <td className="muted" style={{ fontSize: 12.5 }}>{r.edited_by ? `corrected${r.note ? ': ' + r.note : ''}` : ''}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
