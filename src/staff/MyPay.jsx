import { Fragment, useEffect, useMemo, useState } from 'react';
import { FixTimes } from './Salaries.jsx';
import { RequestForm, RequestsList } from './TimeRequests.jsx';
import { hasRole } from '../lib/api.js';
import { api, hoursFmt, toLocal, todayLocal } from '../lib/api.js';
import { longDate, money2 } from '../format.js';
import { DAY_H, MONTH_HOURS, NO_OUT_H, OFF_DAYS, payForRange, recordHours } from '../lib/pay.js';

// Team → My hours & pay: each person sees their own clock-ins and clock-outs and the pay they earned for a period
// they choose (the same rule as the Salaries page, lib/pay.js).
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
const monthEnd = (m) => { const [y, mo] = m.split('-').map(Number); return `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`; };
const prevMonth = (m) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo - 2, 1)).toISOString().slice(0, 7); };

/** person: { id, name } to show someone else (managers, accountant, owner); canEdit: correct / add clock times. */
export default function MyPay({ user, person: personProp = null, canEdit: canEditProp = false }) {
  // managers, the accountant and the owner can open anyone's sheet here (managers and the owner can correct it)
  const boss = hasRole(user, 'manager', 'accountant', 'viewer');
  const [people, setPeople] = useState([]);
  const [pick, setPick] = useState('');
  useEffect(() => { if (boss && !personProp) api('users').then((r) => setPeople(r.users.filter((u) => u.active))).catch(() => {}); }, [boss, personProp]);
  const picked = people.find((u) => String(u.id) === pick && u.id !== user?.id) || null;
  const person = personProp || picked;
  const canEdit = personProp ? canEditProp : !!picked && hasRole(user, 'manager');
  const self = !person;
  const [ask, setAsk] = useState(null); // a request being written: a record, or 'new' for a missing shift
  const [reqTick, setReqTick] = useState(0);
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
  const [fix, setFix] = useState(null);
  const [adding, setAdding] = useState(false);
  const [tick, setTick] = useState(0);
  const reload = () => setTick((t) => t + 1);
  useEffect(() => { setD(null); setErr(''); api(`my-pay?from=${range.from}&to=${range.to}${person ? `&user=${person.id}` : ''}`).then(setD).catch((e) => setErr(e.message)); }, [range.from, range.to, person?.id, tick]);

  const sum = useMemo(() => {
    if (!d) return null;
    const now = Date.parse(d.now);
    const rows = d.records.map((a) => ({ ...a, ...recordHours(a, now) }));
    const worked = rows.reduce((t, r) => t + r.hours, 0);
    const days = new Set(rows.filter((r) => !r.open).map((r) => toLocal(r.in_at).date)).size;
    // each month at the pay it had (pay can change from one month to the next)
    const byMonth = {};
    for (const r of rows) { const m = toLocal(r.in_at).date.slice(0, 7); byMonth[m] = (byMonth[m] || 0) + r.hours; }
    const pay = payForRange(d.pay || {}, d.history, byMonth, d.from, d.to, d.today);
    const rateOf = (r) => payForRange(d.pay || {}, d.history, {}, toLocal(r.in_at).date, toLocal(r.in_at).date, d.today).rate || 0;
    return { rows: rows.map((r) => ({ ...r, rate: rateOf(r) })), worked, days, assumed: rows.filter((r) => r.assumed).length, ...pay };
  }, [d]);

  const p = sum?.pay || d?.pay; // the pay of the last month chosen; null: hours only (a manager without finance)
  return (
    <div className="stack">
      <div className="card">
        <div className="card-head"><div><h2>{person ? `${person.name}: hours${p !== null ? ' & pay' : ''}` : 'My hours & pay'}</h2><p>{person ? 'Clock-ins and clock-outs for the dates you choose.' + (canEdit ? ' Correct a time or add a missing shift (a reason is kept).' : '') : 'Your clock-ins and clock-outs, your daily rate, paid days off and the pay they earn for the dates you choose. Something wrong? Use “Ask to change” on the shift, or ask for a missing shift: a manager approves it.'}</p></div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {boss && !personProp && <select className="cell-input" value={pick} onChange={(e) => { setPick(e.target.value); setFix(null); setAsk(null); }} aria-label="Whose sheet">
              <option value="">My own sheet</option>{people.filter((u) => u.id !== user?.id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>}
            {canEdit && <button className="btn" onClick={() => setAdding(!adding)}>{adding ? 'Close' : '＋ Add a shift'}</button>}
            {self && <button className="btn" onClick={() => setAsk(ask === 'new' ? null : 'new')}>{ask === 'new' ? 'Close' : '＋ Ask for a missing shift'}</button>}
          </div></div>
        {self && ask === 'new' && <RequestForm rec={null} day={range.to} onCancel={() => setAsk(null)} onDone={() => { setAsk(null); setReqTick((t) => t + 1); }} />}
        {adding && d && <AddShift userId={d.person.id} day={range.to} onDone={() => { setAdding(false); reload(); }} />}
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
            <div className="card kpi"><div className="label">Hours worked</div><div className="value">{hoursFmt(sum.worked)}</div><div className="muted" style={{ fontSize: 12.5 }}>{sum.days} day{sum.days === 1 ? '' : 's'}{sum.assumed ? ` · ${sum.assumed} without clock-out (up to ${NO_OUT_H} h, until 1:00)` : ''}</div></div>
            {p?.pay_type === 'monthly' && <div className="card kpi"><div className="label">Paid days off</div><div className="value">{(Math.round(sum.offDays * 10) / 10).toLocaleString('en-US')} days</div><div className="muted" style={{ fontSize: 12.5 }}>{hoursFmt(sum.off)} = {money2(sum.offPay || 0)} · {OFF_DAYS} days × {DAY_H} h a month (share of the dates chosen)</div></div>}
            {p && <div className="card kpi"><div className="label">Rate</div><div className="value">{p.pay_type ? `${money2(sum.daily)} / day` : '–'}</div><div className="muted" style={{ fontSize: 12.5 }}>{p.pay_type ? `${money2(sum.rate)} / hour × ${DAY_H} h` : ''}{p.pay_type === 'monthly' ? ` · ${money2(p.monthly_salary)} a month ÷ ${MONTH_HOURS}` : p.pay_type === 'hourly' ? '' : 'not set yet: ask a manager'}</div></div>}
            {p && <div className="card kpi"><div className="label">Pay earned</div><div className="value">{sum.gross == null ? '–' : money2(sum.gross)}</div><div className="muted" style={{ fontSize: 12.5 }}>{sum.gross == null ? '' : `worked ${money2(sum.workedPay)}${sum.offPay ? ` + days off ${money2(sum.offPay)}` : ''}`} · before advances and payments</div></div>}
          </div>

          <div className="card">
            <h3 style={{ marginTop: 0 }}>Clock-ins {longDate(d.from)} – {longDate(d.to)}</h3>
            {!sum.rows.length ? <p className="muted" style={{ margin: 0 }}>No clock-ins in these dates.</p> : (
              <div className="table-wrap"><table>
                <thead><tr><th>Date</th><th>In</th><th>Out</th><th className="r">Hours</th>{p?.pay_type && <th className="r">Pay</th>}<th>Note</th>{(canEdit || self) && <th />}</tr></thead>
                <tbody>{sum.rows.map((r) => (
                  <Fragment key={r.id}>
                  <tr>
                    <td>{longDate(toLocal(r.in_at).date)}</td>
                    <td>{toLocal(r.in_at).time}</td>
                    <td>{r.out_at ? toLocal(r.out_at).time : r.open ? <span className="pill">working now</span> : <span className="down">missing</span>}</td>
                    <td className="r num">{r.open ? '–' : hoursFmt(r.hours)}{r.assumed ? ' (assumed)' : ''}</td>
                    {p?.pay_type && <td className="r num">{r.open ? '–' : money2(r.hours * r.rate)}</td>}
                    <td className="muted" style={{ fontSize: 12.5 }}>{r.edited_by ? `corrected${r.note ? ': ' + r.note : ''}` : ''}</td>
                    {canEdit && <td><button className="btn small ghost" onClick={() => setFix(fix === r.id ? null : r.id)}>{fix === r.id ? 'Close' : 'Correct'}</button></td>}
                    {self && <td><button className="btn small ghost" onClick={() => setAsk(ask?.id === r.id ? null : r)}>{ask?.id === r.id ? 'Close' : 'Ask to change'}</button></td>}
                  </tr>
                  {self && ask?.id === r.id && <tr><td colSpan={7}><RequestForm rec={r} day={range.to} onCancel={() => setAsk(null)} onDone={() => { setAsk(null); setReqTick((t) => t + 1); }} /></td></tr>}
                  {canEdit && fix === r.id && <tr><td colSpan={7}><FixTimes rec={r} onDone={() => { setFix(null); reload(); }} /></td></tr>}
                  </Fragment>
                ))}</tbody>
              </table></div>
            )}
          </div>
        </>
      )}
      {self && <RequestsList refresh={reqTick} compact />}
    </div>
  );
}

/** A missing shift, added by hand (kept as corrected, with the reason). */
function AddShift({ userId, day, onDone }) {
  const [f, setF] = useState({ in_date: day, in_time: '', out_date: day, out_time: '', note: '' });
  const [err, setErr] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value, ...(k === 'in_date' ? { out_date: e.target.value } : {}) });
  async function save(e) {
    e.preventDefault(); setErr('');
    try { await api('attendance', { method: 'POST', body: { user_id: userId, ...f } }); onDone(); } catch (x) { setErr(x.message); }
  }
  return (
    <form onSubmit={save} className="stack" style={{ gap: 6, marginTop: 10 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label className="field"><span>Clock-in</span><span style={{ display: 'flex', gap: 4 }}><input type="date" value={f.in_date} onChange={set('in_date')} required /><input type="time" value={f.in_time} onChange={set('in_time')} required /></span></label>
        <label className="field"><span>Clock-out</span><span style={{ display: 'flex', gap: 4 }}><input type="date" value={f.out_date} onChange={set('out_date')} /><input type="time" value={f.out_time} onChange={set('out_time')} /></span></label>
        <label className="field" style={{ flex: 1, minWidth: 180 }}><span>Reason (kept)</span><input value={f.note} onChange={set('note')} required maxLength={200} placeholder="e.g. phone was off" /></label>
        <button className="btn small primary">Add</button>
      </div>
      {err && <div className="banner bad"><span>{err}</span></div>}
    </form>
  );
}
