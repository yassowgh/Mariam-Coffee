import { useEffect, useState } from 'react';
import { api, toLocal } from '../lib/api.js';
import { longDate } from '../format.js';

// Clock-time change requests: a barista asks (with a reason), a manager or the owner approves or rejects.
const STATUS = { pending: ['warn', 'Waiting'], approved: ['ok', 'Approved'], rejected: ['bad', 'Rejected'], cancelled: ['', 'Cancelled'] };
const when = (iso) => (iso ? `${longDate(toLocal(iso).date)} ${toLocal(iso).time}` : '–');

/** Ask to change one clock record (rec) or to add a missing shift (rec = null). */
export function RequestForm({ rec, day, onDone, onCancel }) {
  const tIn = rec ? toLocal(rec.in_at) : null, tOut = rec?.out_at ? toLocal(rec.out_at) : null;
  const [f, setF] = useState({ in_date: tIn?.date || day, in_time: tIn?.time || '', out_date: tOut?.date || tIn?.date || day, out_time: tOut?.time || '', note: '' });
  const [err, setErr] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value, ...(k === 'in_date' && !rec ? { out_date: e.target.value } : {}) });
  async function send(e) {
    e.preventDefault(); setErr('');
    try { await api('attendance-requests', { method: 'POST', body: { attendance_id: rec?.id || null, ...f } }); onDone(); } catch (x) { setErr(x.message); }
  }
  return (
    <form onSubmit={send} className="stack" style={{ gap: 6 }}>
      <b style={{ fontSize: 14 }}>{rec ? 'Ask to change this shift' : 'Ask to add a missing shift'}</b>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label className="field"><span>Clock-in</span><span style={{ display: 'flex', gap: 4 }}><input type="date" value={f.in_date} onChange={set('in_date')} required /><input type="time" value={f.in_time} onChange={set('in_time')} required /></span></label>
        <label className="field"><span>Clock-out</span><span style={{ display: 'flex', gap: 4 }}><input type="date" value={f.out_date} onChange={set('out_date')} /><input type="time" value={f.out_time} onChange={set('out_time')} /></span></label>
        <label className="field" style={{ flex: 1, minWidth: 200 }}><span>Why (the manager sees this)</span><input value={f.note} onChange={set('note')} required maxLength={300} placeholder="e.g. I forgot to clock out at 23:30" /></label>
        <button className="btn small primary">Send the request</button>
        {onCancel && <button type="button" className="btn small ghost" onClick={onCancel}>Cancel</button>}
      </div>
      {err && <div className="banner bad"><span>{err}</span></div>}
    </form>
  );
}

/** The list of requests: mine, or (manager / owner) everyone's with Approve / Reject. */
export function RequestsList({ refresh = 0, onDecided, compact = false }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [reply, setReply] = useState({});
  const [showAll, setShowAll] = useState(false);
  const load = () => api('attendance-requests').then(setD).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, [refresh]);
  if (err) return <div className="banner bad"><span>{err}</span></div>;
  if (!d) return null;
  const pending = d.requests.filter((r) => r.status === 'pending');
  const list = showAll ? d.requests : pending;
  if (compact && !d.requests.length) return null;
  const act = async (r, action) => {
    setErr('');
    try { await api('attendance-requests/' + r.id, { method: 'POST', body: { action, reply: reply[r.id] || '' } }); await load(); onDecided?.(); } catch (x) { setErr(x.message); }
  };
  return (
    <div className="card stack" style={{ gap: 8 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'baseline' }}>
        <h3 style={{ margin: 0 }}>{d.canDecide ? 'Clock-time requests' : 'My requests'}{pending.length ? ` · ${pending.length} waiting` : ''}</h3>
        <button className="btn small ghost" onClick={() => setShowAll(!showAll)}>{showAll ? 'Only waiting' : `Show all (${d.requests.length})`}</button>
      </div>
      {!list.length ? <p className="muted" style={{ margin: 0 }}>{showAll ? 'No requests yet.' : 'Nothing waiting. ✓'}</p> : (
        <div className="table-wrap" data-no-tools=""><table>
          <thead><tr>{d.canDecide && <th>Who</th>}<th>Asked</th><th>Now</th><th>Asks for</th><th>Why</th><th>Status</th><th /></tr></thead>
          <tbody>{list.map((r) => (
            <tr key={r.id}>
              {d.canDecide && <td><b>{r.user_name}</b></td>}
              <td style={{ fontSize: 12.5 }}>{when(r.created_at)}</td>
              <td style={{ fontSize: 12.5 }}>{r.attendance_id ? `${when(r.cur_in)} → ${r.cur_out ? toLocal(r.cur_out).time : 'no clock-out'}` : <span className="pill">missing shift</span>}</td>
              <td style={{ fontSize: 12.5 }}><b>{when(r.in_at)} → {r.out_at ? toLocal(r.out_at).time : 'no clock-out'}</b></td>
              <td dir="auto" style={{ maxWidth: 260, whiteSpace: 'normal' }}>{r.note}{r.reply && <div className="muted" style={{ fontSize: 12 }}>Reply: {r.reply}</div>}</td>
              <td><span className={'pill ' + (STATUS[r.status]?.[0] || '')}>{STATUS[r.status]?.[1] || r.status}</span>{r.decided_name && <div className="faint" style={{ fontSize: 11.5 }}>by {r.decided_name}</div>}</td>
              {d.canDecide && <td style={{ whiteSpace: 'nowrap' }}>{r.status === 'pending' && <>
                <input className="cell-input" style={{ width: 140 }} placeholder="Reply (optional)" value={reply[r.id] || ''} onChange={(e) => setReply({ ...reply, [r.id]: e.target.value })} />{' '}
                <button className="btn small primary" onClick={() => act(r, 'approve')}>Approve</button>{' '}
                <button className="btn small ghost" onClick={() => act(r, 'reject')}>Reject</button></>}</td>}
              {!d.canDecide && r.status === 'pending' && <td><button className="btn small ghost" onClick={() => act(r, 'cancel')}>Cancel</button></td>}
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </div>
  );
}
