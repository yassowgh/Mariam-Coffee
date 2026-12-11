import { Fragment, useEffect, useState } from 'react';
import { api, hasRole } from '../lib/api.js';
import { longDate, money2 } from '../format.js';

// Money → To pay: every bill not paid yet (from the "to pay" sheet tab and entered on the site), by when it is due.
const ROW = { bill: ['', 'Bill made'], paid: ['ok', 'Paid'], done: ['ok', 'Already DONE'], incomplete: ['bad', 'Needs an amount'], unmapped: ['bad', 'Category not linked'], ignored: ['', 'Not a bill'], removed: ['', 'Removed'] };
const dir = (t) => (/[؀-ۿ]/.test(t || '') ? 'rtl' : 'ltr');
const addDays = (d, n) => new Date(Date.parse(d) + n * 86400e3).toISOString().slice(0, 10);

export default function ToPay({ user }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState('');
  const [pay, setPay] = useState(null);
  const [showRows, setShowRows] = useState(false);
  const owner = hasRole(user, 'owner');
  const load = () => api('topay').then(setD).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);
  const act = async (label, fn) => { setBusy(label); setMsg(null); try { const r = await fn(); setMsg({ ok: true, text: r || 'Done.' }); await load(); } catch (x) { setMsg({ ok: false, text: x.message }); } finally { setBusy(''); } };
  if (err) return <div className="banner bad"><span>{err}</span></div>;
  if (!d) return <div className="card"><p className="muted" style={{ margin: 0 }}>Loading…</p></div>;
  const due = (b) => b.due_date || b.date;
  const week = addDays(d.today, 7);
  const groups = [
    ['Late', d.bills.filter((b) => due(b) < d.today)],
    ['Due this week', d.bills.filter((b) => due(b) >= d.today && due(b) <= week)],
    ['Later', d.bills.filter((b) => due(b) > week)],
  ];
  const sum = (l) => l.reduce((t, b) => t + b.amount, 0);
  const st = d.status;
  const sync = () => act('Syncing…', async () => { const r = await api('topay/sync', { method: 'POST' }); return `Sheet read: ${r.bills} new bills, ${r.paid} paid, ${r.incomplete + r.unmapped} need attention (in To fix).`; });
  return (
    <div className="stack">
      <div className="card">
        <div className="card-head"><div><h2>To pay</h2>
          <p>Every bill not paid yet. The tab “{d.sheet.tab}” of the <a href={d.sheet.link} target="_blank" rel="noreferrer">expenses sheet</a> is read every hour: each row becomes a bill; when it is marked DONE (or leaves the tab) the bill is marked paid, and the payment row in the expenses log is linked to it, not counted twice.</p></div>
          <button className="btn" disabled={!!busy || d.sheet.enabled === false} onClick={sync}>{busy === 'Syncing…' ? busy : '↻ Sync now'}</button></div>
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>
          {d.sheet.enabled === false ? 'Reading the “to pay” tab is turned off. ' : st ? (st.ok ? `Last read ${longDate(st.at.slice(0, 10))} ${st.at.slice(11, 16)} UTC. ` : `Last read failed: ${st.error}. `) : 'Not read yet. '}
          {d.sheet.enabled === false
            ? <button className="btn small" disabled={!!busy} onClick={() => act('on', async () => { await api('topay/settings', { method: 'PUT', body: { enabled: true } }); return 'Turned on and read.'; })}>Turn on</button>
            : owner && <button className="btn small ghost" disabled={!!busy} onClick={() => confirm('Undo the import? Unpaid bills made from the sheet are deleted (kept in deleted records) and the tab is no longer read until you turn it on again. Paid ones stay.') && act('undo', async () => { const r = await api('topay/undo', { method: 'POST' }); return `Undone: ${r.deleted} unpaid bills removed${r.keptPaid ? `, ${r.keptPaid} paid ones kept` : ''}. Reading is off.`; })}>Undo the import</button>}
        </p>
        {msg && <div className={'banner ' + (msg.ok ? 'ok' : 'bad')} style={{ marginTop: 8 }}><span>{msg.text}</span></div>}
      </div>

      <div className="kpis">{groups.map(([l, list]) => <div key={l} className="card kpi"><div className="label">{l}</div><div className="value" style={l === 'Late' && list.length ? { color: 'var(--bad-text)' } : null}>{money2(sum(list))}</div><div className="muted" style={{ fontSize: 12.5 }}>{list.length} bill{list.length === 1 ? '' : 's'}</div></div>)}</div>

      {groups.map(([l, list]) => list.length > 0 && (
        <div key={l} className="card stack">
          <h3 style={{ margin: 0 }}>{l} · {money2(sum(list))}</h3>
          <div className="table-wrap"><table>
            <thead><tr><th>Due</th><th>What</th><th>Category</th><th>Pay from</th><th className="r">Amount</th><th>From</th><th /></tr></thead>
            <tbody>{list.map((b) => <Fragment key={b.id}><tr>
              <td style={due(b) < d.today ? { color: 'var(--bad-text)' } : null}>{longDate(due(b))}</td>
              <td dir={dir(b.name)} style={{ maxWidth: 280, whiteSpace: 'normal' }}>{b.name}{b.reason && <div className="faint" style={{ fontSize: 12 }} dir="auto">{b.reason}</div>}</td>
              <td>{b.category || '–'}</td><td>{b.account || '–'}</td><td className="r num">{money2(b.amount)}</td>
              <td>{(b.import_ref || '').startsWith('topay:') ? <span className="pill">sheet</span> : <span className="pill">site</span>}</td>
              <td><button className="btn small" aria-expanded={pay?.id === b.id} onClick={() => setPay(pay?.id === b.id ? null : b)}>{pay?.id === b.id ? 'Close' : 'Mark paid'}</button></td>
            </tr>
            {pay?.id === b.id && <tr><td colSpan={7}><PayForm bill={b} accounts={d.accounts} today={d.today} onClose={() => setPay(null)} onDone={(t) => { setPay(null); setMsg({ ok: true, text: t }); load(); window.scrollTo(0, 0); }} /></td></tr>}
            </Fragment>)}</tbody>
          </table></div>
        </div>
      ))}
      {!d.bills.length && <div className="card"><p className="muted" style={{ margin: 0 }}>Nothing to pay. ✓</p></div>}

      <div className="card stack">
        <button className="btn ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setShowRows(!showRows)}>{showRows ? 'Hide' : 'Show'} the rows of the “to pay” tab ({d.rows.length})</button>
        {showRows && <div className="table-wrap"><table>
          <thead><tr><th>Row</th><th>Date</th><th>Category</th><th>Description</th><th>Pay from</th><th className="r">Amount</th><th>Notes</th><th>Status</th></tr></thead>
          <tbody>{d.rows.map((r) => <tr key={r.key}>
            <td className="num">{r.row_no}</td><td>{r.date ? longDate(r.date) : '–'}</td><td dir={dir(r.category)}>{r.category || '–'}</td>
            <td dir={dir(r.description)} style={{ maxWidth: 260, whiteSpace: 'normal' }}>{r.description || '–'}</td><td>{r.method || '–'}</td>
            <td className="r num">{r.amount != null ? money2(r.amount) : r.usd ? `$${r.usd}` : '–'}</td><td dir="auto">{r.notes || ''}</td>
            <td><span className={'pill ' + (ROW[r.status]?.[0] || '')}>{ROW[r.status]?.[1] || r.status}</span>{r.detail && <div className="muted" style={{ fontSize: 12, maxWidth: 260, whiteSpace: 'normal' }}>{r.detail}</div>}</td>
          </tr>)}</tbody>
        </table></div>}
      </div>
    </div>
  );
}

function PayForm({ bill, accounts, today, onClose, onDone }) {
  const [acc, setAcc] = useState(() => String(accounts.find((a) => a.name === bill.account)?.id || '')); // the planned account
  const [date, setDate] = useState(today);
  const [paid, setPaid] = useState(String(bill.amount));
  const [err, setErr] = useState('');
  const amt = Number(String(paid).replace(',', '.'));
  const part = amt > 0 && amt < bill.amount - 0.005;
  return (
    <form className="stack" style={{ gap: 8, padding: '6px 0' }} onSubmit={async (e) => {
      e.preventDefault();
      try {
        if (!(amt > 0) || amt > bill.amount + 0.005) throw new Error(`Type an amount between 0 and ${money2(bill.amount)}.`);
        await api('topay/pay/' + bill.id, { method: 'POST', body: { account_id: acc, date, ...(part ? { amount: amt } : {}) } });
        onDone(part ? `${money2(amt)} paid on “${bill.name}”; ${money2(bill.amount - amt)} still to pay.` : `“${bill.name}” marked paid.`);
      } catch (x) { setErr(x.message); }
    }}>
      <b>Mark paid · {bill.name} ({money2(bill.amount)})</b>
      <div className="form-grid">
        <label className="field"><span>Paid from</span><select value={acc} onChange={(e) => setAcc(e.target.value)} required><option value="">Choose…</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
        <label className="field"><span>Payment date</span><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        <label className="field"><span>Amount paid (TL)</span><input inputMode="decimal" value={paid} onChange={(e) => setPaid(e.target.value)} /></label>
      </div>
      <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>{part ? `A part payment: ${money2(amt)} is saved as paid and ${money2(bill.amount - amt)} stays to pay on this bill.` : 'Pay less than the full amount for a part payment. For a bill from the sheet, you can also write DONE in its row: the next sync marks it paid.'}</p>
      <div style={{ display: 'flex', gap: 6 }}><button className="btn primary">{part ? `Pay ${money2(amt)} (part)` : 'Confirm payment'}</button><button type="button" className="btn ghost" onClick={onClose}>Cancel</button></div>
      {err && <div className="banner bad" style={{ marginTop: 8 }}><span>{err}</span></div>}
    </form>
  );
}
