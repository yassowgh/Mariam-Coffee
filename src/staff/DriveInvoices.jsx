import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { longDate, money2 } from '../format.js';
import { InvoiceScan } from './Invoices.jsx';

// Invoices from the Google Drive folder, read every hour (Accounting → Google Drive).
const STATUS = {
  saved: ['ok', 'Saved (paid)'],
  saved_unpaid: ['', 'Saved as unpaid'],
  unclear: ['bad', 'Needs information'],
  duplicate: ['', 'Already saved'],
  skipped: ['', 'Not an invoice file'],
  ignored: ['', 'Not an invoice'],
  error: ['bad', 'Could not read, trying again'],
  matched: ['ok', 'Proof of a cost'],
  no_cost: ['', 'No cost in the sheet yet'],
};
const when = (iso) => (iso ? `${longDate(new Date(iso).toISOString().slice(0, 10))} ${new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : '');

export default function DriveInvoices({ ctx, onChange }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [filter, setFilter] = useState('todo');
  const [checking, setChecking] = useState(null);
  const [msg, setMsg] = useState('');
  const load = () => api('drive-invoices').then(setD).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);
  if (err) return <div className="banner bad"><span>{err}</span></div>;
  if (!d) return <div className="card"><p className="muted" style={{ margin: 0 }}>Loading…</p></div>;
  if (!d.setUp) return <div className="card"><div className="card-head"><div><h2>Google Drive invoices</h2><p>Not set up yet. The owner connects the folder in Settings → Google Drive invoices. After that, every new invoice in the folder is read each hour and saved here.</p></div></div></div>;
  if (checking) {
    return (
      <div className="stack">
        <div><button className="btn" onClick={() => { setChecking(null); load(); }}>← Back to Google Drive invoices</button></div>
        <InvoiceScan ctx={ctx} driveFile={checking}
          onSaved={async (it, r) => { if (r?.invoice_id) await api(`drive-invoices/${checking.file_id}/done`, { method: 'POST', body: { invoice_id: r.invoice_id } }).catch(() => {}); }}
          onDone={(t) => { setChecking(null); setMsg(t || 'Saved.'); load(); onChange?.(); }} />
      </div>
    );
  }
  const todo = d.files.filter((f) => ['unclear', 'saved_unpaid', 'error', 'no_cost'].includes(f.status));
  const list = filter === 'todo' ? todo : filter === 'saved' ? d.files.filter((f) => f.status.startsWith('saved')) : d.files;
  const st = d.status;
  const run = async () => {
    setBusy('Reading the folder…'); setMsg('');
    try { const r = await api('drive-invoices/run', { method: 'POST', body: {} }); setMsg(r.ok === false ? `Google Drive: ${r.error}` : `Done: ${r.saved} saved, ${r.unclear} need information, ${r.duplicate} already saved${r.waiting ? `, ${r.waiting} more next time` : ''}.`); load(); onChange?.(); } catch (x) { setMsg(x.message); } finally { setBusy(''); }
  };
  return (
    <div className="card stack">
      <div className="card-head"><div><h2>Google Drive invoices</h2>
        <p>Every hour the website reads the new invoices and payment slips in the Drive folder and attaches each one to its cost from the expenses sheet (same amount within 5 days): an invoice’s lines go to Item costs and its goods into the stock. Documents with no cost in the sheet yet wait here and in Reconciliation. Unreadable ones are emailed to the management and can be finished here.</p></div>
        <button className="btn" disabled={!!busy} onClick={run}>{busy || '↻ Read the folder now'}</button></div>
      {st && <p className="muted" style={{ margin: 0 }}>Last read {when(st.at)} · {st.files ?? 0} files in the folder{st.waiting ? ` · ${st.waiting} waiting for the next run` : ''}{st.ok === false ? '' : ''}</p>}
      {st?.ok === false && <div className="banner bad"><span>Google Drive: {st.error}</span></div>}
      {msg && <div className="banner ok" role="status"><span>{msg}</span></div>}
      <div className="seg" role="group" aria-label="Show">{[['todo', `To finish (${todo.length})`], ['saved', 'Saved'], ['all', `All (${d.files.length})`]].map(([k, l]) => <button key={k} aria-pressed={filter === k} onClick={() => setFilter(k)}>{l}</button>)}</div>
      {!list.length ? <p className="muted" style={{ margin: 0 }}>{filter === 'todo' ? 'Nothing to finish.' : 'No files yet.'}</p> : (
        <div className="table-wrap"><table>
          <thead><tr><th>File</th><th>Status</th><th>Supplier</th><th>Date</th><th className="r">Total</th><th>Details</th><th /></tr></thead>
          <tbody>{list.map((f) => (
            <tr key={f.file_id}>
              <td style={{ minWidth: 160, maxWidth: 240, whiteSpace: 'normal', overflowWrap: 'break-word' }}>{f.link ? <a href={f.link} target="_blank" rel="noreferrer">{f.folder}{f.name}</a> : `${f.folder}${f.name}`}<div className="muted" style={{ fontSize: 12 }}>{when(f.processed_at)}</div></td>
              <td><span className={'pill ' + (STATUS[f.status]?.[0] || '')}>{STATUS[f.status]?.[1] || f.status}</span></td>
              <td>{f.supplier || '–'}</td>
              <td>{f.invoice_date ? longDate(f.invoice_date) : '–'}</td>
              <td className="r num">{f.total != null ? money2(f.total) : '–'}</td>
              <td style={{ minWidth: 220, maxWidth: 380, fontSize: 13, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{f.detail || ''}{f.stock && <div className="muted">Stock: {f.stock}</div>}</td>
              <td style={{ whiteSpace: 'nowrap' }}>{d.proof && ['unclear', 'no_cost'].includes(f.status) && <span className="muted" style={{ fontSize: 12.5 }}>Attach it to its cost in<br />Accounting → Reconciliation</span>}
                {!d.proof && f.status === 'unclear' && <><button className="btn small primary" onClick={() => setChecking(f)}>Check and save</button>{' '}
                <button className="btn small ghost" onClick={async () => { await api(`drive-invoices/${f.file_id}/done`, { method: 'POST', body: { ignore: true } }); load(); }}>Not an invoice</button></>}
                {f.status === 'saved_unpaid' && <span className="muted" style={{ fontSize: 12.5 }}>Mark it paid in Records</span>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </div>
  );
}
