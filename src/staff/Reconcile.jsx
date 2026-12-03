import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api.js';
import { longDate, money2 } from '../format.js';

// Accounting → Reconciliation: the expenses sheet (the costs) against the documents from Google Drive (the proof).
const ROW = {
  imported: ['ok', 'Cost made'], linked: ['ok', 'Already recorded'], check: ['bad', 'Choose the cost'],
  incomplete: ['bad', 'Incomplete in the sheet'], unmapped: ['bad', 'Category / account not linked'],
  ignored: ['', 'Not a cost'], removed: ['', 'Removed from the sheet'],
};
const when = (iso) => (iso ? `${longDate(iso.slice(0, 10))} ${new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : '');
const dir = (t) => (/[؀-ۿ]/.test(t || '') ? 'rtl' : 'ltr');

export default function Reconcile({ onChange }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState('');
  const [month, setMonth] = useState('all');
  const [tab, setTab] = useState('attention');
  const load = () => api('reconcile').then(setD).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);
  const months = useMemo(() => [...new Set((d?.rows || []).map((r) => r.date?.slice(0, 7)).filter(Boolean))].sort().reverse(), [d]);
  if (err) return <div className="banner bad"><span>{err}</span></div>;
  if (!d) return <div className="card"><p className="muted" style={{ margin: 0 }}>Loading…</p></div>;
  const inMonth = (r) => month === 'all' || (r.date || '').startsWith(month) || (!r.date && month === 'all');
  const live = d.rows.filter((r) => r.status !== 'removed' && inMonth(r));
  const attention = live.filter((r) => ['check', 'incomplete', 'unmapped'].includes(r.status));
  const costs = live.filter((r) => ['imported', 'linked'].includes(r.status) && !r.e_deleted);
  const noProof = costs.filter((r) => !r.invoices && !r.docs);
  const docs = d.docs.filter((x) => month === 'all' || (x.invoice_date || '').startsWith(month));
  const sum = (l, f = (r) => r.amount) => l.reduce((t, r) => t + (Number(f(r)) || 0), 0);
  const act = async (label, fn) => { setBusy(label); setMsg(null); try { const r = await fn(); setMsg({ ok: true, text: r || 'Done.' }); await load(); onChange?.(); } catch (x) { setMsg({ ok: false, text: x.message }); } finally { setBusy(''); } };
  const sync = () => act('Reading the sheet…', async () => { const r = await api('reconcile/sync', { method: 'POST' }); return `Sheet read: ${r.rows} rows · ${r.imported} new costs · ${r.linked} already recorded · ${r.check + r.incomplete + r.unmapped} need you${r.removed ? ` · ${r.removed} removed` : ''}.`; });
  const st = d.status;
  return (
    <div className="stack">
      <div className="card">
        <div className="card-head"><div><h2>Reconciliation</h2>
          <p>The <a href={d.sheet.link} target="_blank" rel="noreferrer">expenses sheet</a> (tab “{d.sheet.tab}”) is the list of costs: each row becomes a cost here, every hour. The invoices and payment slips in the Google Drive folder are the proof: each is attached to the cost with the same amount (±1 TL) within 5 days. Here you see what does not match.</p></div>
          <button className="btn" disabled={!!busy} onClick={sync}>{busy === 'Reading the sheet…' ? busy : '↻ Read the sheet now'}</button></div>
        <p className="muted" style={{ margin: 0 }}>{st ? (st.ok ? `Last read ${when(st.at)} · ${st.rows} rows.` : `Last try ${when(st.at)} failed: ${st.error}`) : 'Not read yet.'}{!d.drive && ' · Google Drive is not connected yet (Settings → Google Drive invoices), so no documents are compared.'}</p>
        {msg && <div className={'banner ' + (msg.ok ? 'ok' : 'bad')} style={{ marginTop: 8 }}><span>{msg.text}</span></div>}
      </div>

      <div className="kpis">
        <div className="card kpi"><div className="label">Costs from the sheet</div><div className="value">{costs.length}</div><div className="muted" style={{ fontSize: 12.5 }}>{money2(sum(costs))}</div></div>
        <div className="card kpi"><div className="label">With an invoice or slip</div><div className="value">{costs.length - noProof.length}</div><div className="muted" style={{ fontSize: 12.5 }}>{money2(sum(costs) - sum(noProof))}</div></div>
        <div className="card kpi"><div className="label">Costs without proof</div><div className="value" style={noProof.length ? { color: 'var(--bad-text)' } : null}>{noProof.length}</div><div className="muted" style={{ fontSize: 12.5 }}>{money2(sum(noProof))}</div></div>
        <div className="card kpi"><div className="label">Documents without a cost</div><div className="value" style={docs.length ? { color: 'var(--bad-text)' } : null}>{docs.length}</div><div className="muted" style={{ fontSize: 12.5 }}>{money2(sum(docs, (x) => x.total))}</div></div>
        <div className="card kpi"><div className="label">Rows that need you</div><div className="value" style={attention.length ? { color: 'var(--bad-text)' } : null}>{attention.length}</div><div className="muted" style={{ fontSize: 12.5 }}>{money2(sum(attention))}</div></div>
      </div>

      <div className="card stack">
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <div className="seg" role="group" aria-label="Show">{[['attention', `Need you (${attention.length})`], ['noproof', `Costs without proof (${noProof.length})`], ['docs', `Documents without a cost (${docs.length})`], ['all', `All rows (${live.length})`], ['links', 'Categories & accounts']].map(([k, l]) => <button key={k} aria-pressed={tab === k} onClick={() => setTab(k)}>{l}</button>)}</div>
          <select className="cell-input" style={{ maxWidth: 170 }} value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month"><option value="all">All months</option>{months.map((m) => <option key={m} value={m}>{m}</option>)}</select>
        </div>

        {tab === 'attention' && (!attention.length ? <p className="muted" style={{ margin: 0 }}>Nothing needs you. ✓</p> : <RowTable rows={attention} actions busy={busy} act={act} />)}
        {tab === 'noproof' && (!noProof.length ? <p className="muted" style={{ margin: 0 }}>Every cost has an invoice or a payment slip. ✓</p> : <>
          <p className="muted" style={{ margin: 0 }}>Costs in the sheet with no invoice or payment slip found in the Drive folder. Add the document to the folder (it is matched within the hour), or attach a document from “Documents without a cost”.</p>
          <RowTable rows={noProof} />
        </>)}
        {tab === 'docs' && (!docs.length ? <p className="muted" style={{ margin: 0 }}>Every document is attached to a cost. ✓</p> : <DocTable docs={docs} costs={costs} busy={busy} act={act} />)}
        {tab === 'all' && <RowTable rows={live} actions busy={busy} act={act} />}
        {tab === 'links' && <Links d={d} busy={busy} act={act} />}
      </div>
    </div>
  );
}

function RowTable({ rows, actions, busy, act }) {
  return (
    <div className="table-wrap"><table>
      <thead><tr><th>Row</th><th>Date</th><th>Category</th><th>Description</th><th>Paid from</th><th className="r">Amount</th><th>Status</th><th>Proof</th>{actions && <th />}</tr></thead>
      <tbody>{rows.map((r) => (
        <tr key={r.key}>
          <td className="num">{r.row_no}</td>
          <td>{r.date ? longDate(r.date) : <span style={{ color: 'var(--bad-text)' }}>no date</span>}</td>
          <td dir={dir(r.category)}>{r.category || '–'}</td>
          <td dir={dir(r.description)} style={{ maxWidth: 260, whiteSpace: 'normal' }}>{r.description || '–'}{r.notes && <div className="muted" style={{ fontSize: 12 }}>{r.notes}</div>}</td>
          <td>{r.method || '–'}</td>
          <td className="r num">{r.amount != null ? money2(r.amount) : r.usd ? `$${r.usd}` : '–'}</td>
          <td><span className={'pill ' + (ROW[r.status]?.[0] || '')}>{ROW[r.status]?.[1] || r.status}</span>{r.detail && <div className="muted" style={{ fontSize: 12, maxWidth: 300, whiteSpace: 'normal' }}>{r.detail}</div>}{r.expense_id && <div className="muted" style={{ fontSize: 12 }}>cost #{r.expense_id}</div>}</td>
          <td>{r.invoices ? <span className="pill ok">invoice</span> : r.docs ? <span className="pill ok">slip</span> : ['imported', 'linked'].includes(r.status) ? <span className="pill bad">none</span> : ''}</td>
          {actions && <td style={{ whiteSpace: 'nowrap' }}>{r.status === 'check' && <CheckActions r={r} busy={busy} act={act} />}
            {['check', 'incomplete', 'unmapped'].includes(r.status) && <button className="btn small ghost" disabled={!!busy} onClick={() => act('ignore', async () => { await api('reconcile/row/' + encodeURIComponent(r.key), { method: 'POST', body: { action: 'ignore' } }); return 'Marked as not a cost.'; })}>Not a cost</button>}
            {r.status === 'ignored' && <button className="btn small ghost" disabled={!!busy} onClick={() => act('reset', async () => { await api('reconcile/row/' + encodeURIComponent(r.key), { method: 'POST', body: { action: 'reset' } }); await api('reconcile/sync', { method: 'POST' }); return 'Looked at again.'; })}>Undo</button>}</td>}
        </tr>
      ))}</tbody>
    </table></div>
  );
}

function CheckActions({ r, busy, act }) {
  const ids = [...(r.detail || '').matchAll(/#(\d+)/g)].map((x) => x[1]);
  return (
    <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}>
      {ids.map((id) => <button key={id} className="btn small" disabled={!!busy} onClick={() => act('link', async () => { await api('reconcile/row/' + encodeURIComponent(r.key), { method: 'POST', body: { action: 'link', expense_id: id } }); return `Linked to cost #${id}.`; })}>It is #{id}</button>)}
      <button className="btn small" disabled={!!busy} onClick={() => act('new', async () => { await api('reconcile/row/' + encodeURIComponent(r.key), { method: 'POST', body: { action: 'new' } }); return 'New cost made.'; })}>New cost</button>
    </span>
  );
}

function DocTable({ docs, costs, busy, act }) {
  const [pick, setPick] = useState({});
  return (
    <>
      <p className="muted" style={{ margin: 0 }}>Invoices and slips from the Drive folder with no cost of the same amount within 5 days. Often the row is not in the sheet yet (it is matched by itself within the hour once it is), or the amount differs: then choose the cost here.</p>
      <div className="table-wrap"><table>
        <thead><tr><th>Document</th><th>Supplier</th><th>Date</th><th className="r">Total</th><th>Why</th><th>Attach to cost</th></tr></thead>
        <tbody>{docs.map((x) => {
          const near = costs.filter((c) => c.date && x.invoice_date && Math.abs(Date.parse(c.date) - Date.parse(x.invoice_date)) <= 15 * 86400e3)
            .sort((a, b) => Math.abs((a.amount || 0) - (x.total || 0)) - Math.abs((b.amount || 0) - (x.total || 0))).slice(0, 25);
          return (
            <tr key={x.file_id}>
              <td style={{ maxWidth: 220, whiteSpace: 'normal' }}>{x.link ? <a href={x.link} target="_blank" rel="noreferrer">{x.folder}{x.name}</a> : x.name}</td>
              <td>{x.supplier || '–'}</td>
              <td>{x.invoice_date ? longDate(x.invoice_date) : '–'}</td>
              <td className="r num">{x.total != null ? money2(x.total) : '–'}</td>
              <td style={{ maxWidth: 280, whiteSpace: 'normal', fontSize: 12.5 }}>{x.detail}</td>
              <td style={{ whiteSpace: 'nowrap' }}>
                <select className="cell-input" style={{ maxWidth: 240 }} value={pick[x.file_id] || ''} onChange={(e) => setPick({ ...pick, [x.file_id]: e.target.value })} aria-label="Cost">
                  <option value="">Choose a cost…</option>
                  {near.map((c) => <option key={c.key} value={c.expense_id}>#{c.expense_id} · {c.date} · {money2(c.amount)} · {(c.description || c.category || '').slice(0, 30)}</option>)}
                </select>{' '}
                <button className="btn small" disabled={!pick[x.file_id] || !!busy} onClick={() => act('attach', async () => { await api('reconcile/doc/' + encodeURIComponent(x.file_id), { method: 'POST', body: { expense_id: pick[x.file_id] } }); return `Attached to cost #${pick[x.file_id]}.`; })}>Attach</button>
              </td>
            </tr>
          );
        })}</tbody>
      </table></div>
    </>
  );
}

function Links({ d, busy, act }) {
  const [cats, setCats] = useState(() => Object.fromEntries(d.catMap.map((x) => [x.label, x.id || ''])));
  const [accs, setAccs] = useState(() => Object.fromEntries(d.accMap.map((x) => [x.label, x.id || ''])));
  return (
    <div className="stack">
      <p className="muted" style={{ margin: 0 }}>How the sheet’s categories and payment methods become categories and accounts here. Ones you have not chosen are guessed (shown as chosen below); change any, then save: the sheet is read again.</p>
      <div className="grid two">
        <div><b>Categories</b>
          {d.catMap.map((x) => <label key={x.label} className="field" style={{ marginTop: 6 }}><span dir={dir(x.label)}>{x.label}{x.chosen ? '' : ' (guessed)'}</span>
            <select value={cats[x.label] || ''} onChange={(e) => setCats({ ...cats, [x.label]: e.target.value })}><option value="">Not linked</option>{d.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>)}
        </div>
        <div><b>Payment methods → accounts</b>
          {d.accMap.map((x) => <label key={x.label} className="field" style={{ marginTop: 6 }}><span>{x.label}{x.chosen ? '' : ' (guessed)'}</span>
            <select value={accs[x.label] || ''} onChange={(e) => setAccs({ ...accs, [x.label]: e.target.value })}><option value="">Not linked</option>{d.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>)}
        </div>
      </div>
      <div><button className="btn primary" disabled={!!busy} onClick={() => act('links', async () => { const r = await api('reconcile/settings', { method: 'PUT', body: { catMap: cats, accMap: accs } }); return r.sync?.error ? `Saved, but the sheet could not be read: ${r.sync.error}` : 'Saved, and the sheet was read again.'; })}>Save</button></div>
    </div>
  );
}
