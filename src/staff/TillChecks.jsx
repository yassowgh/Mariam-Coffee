import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api.js';
import { longDate, money2 } from '../format.js';

// Till checks: orders deleted or changed on the till, and who was logged in (managers, finance, owner).
const KIND = {
  closed_deleted: ['bad', 'Paid order deleted'],
  closed_changed: ['bad', 'Paid order changed'],
  open_deleted: ['bad', 'Open order deleted'],
  open_reduced: ['', 'Items removed from an open order'],
  gap: ['bad', 'Order number missing'],
};
const when = (s) => (s ? `${longDate(s.slice(0, 10))} ${s.slice(11, 16)}` : '');
const ago = (iso) => { if (!iso) return ''; const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };

// the rows on screen (tab, kind and search applied) as a CSV file for Excel
function exportCsv(list, who) {
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const head = ['Kind', 'When', 'Between (from)', 'Between (to)', 'Receipt no', 'Till order no', 'Table / name', 'Amount TL', 'Amount before TL', 'Payment', 'Items', 'Items before', 'Rung up by', 'Logged in', 'Details', 'Found at', 'History (before monitoring)', 'Emailed'];
  const rows = list.map((e) => [KIND[e.kind]?.[1] || e.kind, e.order_at || '', e.window_from || '', e.window_to || '', e.receipt_no || '', e.order_uno || '', e.dealer || '',
    e.amount ?? '', e.before_amount ?? '', e.payment || '', e.items || '', e.before_items || '', e.rung_by != null ? who(e.rung_by) : '', e.shift_users.map(who).join(', '),
    e.detail || '', e.detected_at, e.baseline ? 'yes' : 'no', e.emailed ? 'yes' : 'no']);
  const csv = '\ufeff' + [head, ...rows].map((r) => r.map(esc).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `mariam-till-deleted-orders-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

export default function TillChecks() {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [show, setShow] = useState('new');
  const [kind, setKind] = useState('all');
  const [q, setQ] = useState('');
  const [openId, setOpenId] = useState(null);
  const [names, setNames] = useState({});
  const [msg, setMsg] = useState('');
  const load = () => api('till-checks').then((r) => { setD(r); setNames(r.names || {}); }).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);
  const who = (u) => (u == null ? '–' : d?.names?.[u] ? `${d.names[u]}` : `Till user ${u}`);
  const inTab = useMemo(() => (d?.events || []).filter((e) => show === 'all' || (show === 'new' ? !e.baseline : e.baseline)), [d, show]);
  const kindCount = (k) => inTab.filter((e) => e.kind === k).length;
  const list = useMemo(() => inTab.filter((e) => (kind === 'all' || e.kind === kind)
    && (!q || `${e.items || ''} ${e.before_items || ''} ${e.receipt_no || ''} ${e.order_uno || ''} ${e.dealer || ''}`.toLowerCase().includes(q.toLowerCase()))), [inTab, kind, q]);
  if (err) return <div className="banner bad" role="alert"><span>{err}</span></div>;
  if (!d) return <p className="muted">Loading…</p>;
  const st = d.status;
  const fresh = d.events.filter((e) => !e.baseline);
  const hist = d.events.filter((e) => e.baseline);
  const sum = (l) => l.reduce((t, e) => t + (Number(e.amount) || 0), 0);
  return (
    <div className="stack">
      {!st ? (
        <div className="card"><div className="card-head"><div><h2>Till checks</h2>
          <p>No till data yet. The POS uploader version 3 sends the till’s order tables every 30 minutes; install it on the café computer from Settings → POS automatic upload. The first upload sets the starting point; from then on every deleted or changed order is emailed to managers, finance and the owner.</p></div></div></div>
      ) : (
        <div className="kpis">
          <div className="card kpi"><div className="label">Logged in on the till now</div><div className="value" style={{ fontSize: 20 }}>{st.session ? who(st.session.user) : 'No open session'}</div><div className="muted" style={{ fontSize: 12.5 }}>{st.session ? `since ${when(st.session.start)}` : st.lastShifts?.[0] ? `last session ended ${when(st.lastShifts[0].end)}` : ''}</div></div>
          <div className="card kpi"><div className="label">Till data</div><div className="value" style={{ fontSize: 20 }}>{ago(st.at)}</div><div className="muted" style={{ fontSize: 12.5 }}>last order {when(st.lastOrder)}</div></div>
          <div className="card kpi"><div className="label">Open orders now</div><div className="value">{st.open}</div><div className="muted" style={{ fontSize: 12.5 }}>{money2(st.openTotal)} not paid yet</div></div>
          <div className="card kpi"><div className="label">Found since monitoring</div><div className="value" style={fresh.length ? { color: 'var(--bad-text)' } : null}>{fresh.length}</div><div className="muted" style={{ fontSize: 12.5 }}>{money2(sum(fresh))}</div></div>
          <div className="card kpi"><div className="label">Found in the history</div><div className="value">{hist.length}</div><div className="muted" style={{ fontSize: 12.5 }}>before monitoring · {money2(sum(hist))}</div></div>
        </div>
      )}
      {msg && <div className="banner ok" role="status"><span>{msg}</span></div>}

      <div className="card stack">
        <div className="card-head"><div><h2>Deleted and changed orders</h2>
          <p>Every till upload is compared with the one before. “Order number missing” = the till skipped a closed-order number: the order was deleted; when the accounts still hold its receipt, its items are shown. “Logged in” = who had the till session open at that time.</p></div></div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <div className="seg" role="group" aria-label="Show">{[['new', `Since monitoring (${fresh.length})`], ['history', `History (${hist.length})`], ['all', 'All']].map(([k, l]) => <button key={k} aria-pressed={show === k} onClick={() => setShow(k)}>{l}</button>)}</div>
          <select className="cell-input" style={{ maxWidth: 280 }} value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Kind" autoComplete="off"><option value="all">All kinds ({inTab.length})</option>{Object.entries(KIND).map(([k, [, l]]) => <option key={k} value={k}>{l} ({kindCount(k)})</option>)}</select>
          <input className="inv-search" style={{ margin: 0 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Item, receipt, table…" />
          <button className="btn" disabled={!list.length} onClick={() => exportCsv(list, who)}>⬇ Export ({list.length})</button>
        </div>
        {!list.length ? (
          (kind !== 'all' || q) && inTab.length
            ? <p className="muted" style={{ margin: 0 }}>None match the filter{kind !== 'all' ? ` “${KIND[kind][1]}”` : ''}{q ? ` and the search “${q}”` : ''}; {inTab.length} are hidden. <button className="btn small" onClick={() => { setKind('all'); setQ(''); }}>Show all</button></p>
            : <p className="muted" style={{ margin: 0 }}>{show === 'new' ? 'Nothing deleted or changed since monitoring started.' : 'Nothing here.'}</p>
        ) : <>
          <p className="muted" style={{ margin: 0 }}>{list.length} · {money2(sum(list))} where the amount is known</p>
          <div className="table-wrap"><table>
            <thead><tr><th>When</th><th>What</th><th>Receipt / order</th><th className="r">Amount</th><th>Items</th><th>Rung up by</th><th>Logged in</th><th /></tr></thead>
            <tbody>{list.slice(0, 500).flatMap((e) => [
              <tr key={e.id}>
                <td>{e.order_at ? when(e.order_at) : e.window_from ? <span title="Between these two times">{when(e.window_from)} – {e.window_to.slice(11, 16)}</span> : <span className="muted">time not known</span>}</td>
                <td><span className={'pill ' + KIND[e.kind][0]}>{KIND[e.kind][1]}</span></td>
                <td>{e.receipt_no ? `#${e.receipt_no}` : ''}{e.order_uno ? <span className="muted"> · {e.order_uno}</span> : ''}{e.dealer ? <span className="muted"> · “{e.dealer}”</span> : ''}</td>
                <td className="r num">{e.amount != null ? money2(e.amount) : '–'}{e.before_amount != null && <div className="muted" style={{ fontSize: 12 }}>was {money2(e.before_amount)}</div>}</td>
                <td style={{ maxWidth: 300 }}>{e.items || <span className="muted">not known</span>}</td>
                <td>{who(e.rung_by)}</td>
                <td>{e.shift_users.length ? e.shift_users.map(who).join(', ') : <span className="muted">not known</span>}</td>
                <td><button className="btn small ghost" onClick={() => setOpenId(openId === e.id ? null : e.id)}>{openId === e.id ? 'Hide' : 'Details'}</button></td>
              </tr>,
              openId === e.id && <tr key={e.id + '-d'}><td colSpan={8}><div className="stack" style={{ gap: 4 }}>
                {e.detail && <div>{e.detail}</div>}
                {e.before_items && <div><b>Before:</b> {e.before_items}{e.before_amount != null ? ` (${money2(e.before_amount)})` : ''}</div>}
                {e.items && <div><b>{e.before_items ? 'After' : 'Items'}:</b> {e.items}{e.amount != null ? ` (${money2(e.amount)}${e.payment ? ', ' + e.payment : ''})` : ''}</div>}
                {e.kind === 'gap' && e.window_from && <div className="muted">Between the orders at {when(e.window_from)} and {when(e.window_to)}.</div>}
                <div className="muted">Found {new Date(e.detected_at).toLocaleString('en-GB')}{e.baseline ? ' (in the history, when monitoring started)' : e.emailed ? ' · emailed' : ''}</div>
              </div></td></tr>,
            ])}</tbody>
          </table></div>
          {list.length > 500 && <p className="muted">Showing the first 500. Use the search or the kind to narrow it.</p>}
        </>}
      </div>

      {st?.lastShifts?.length > 0 && (
        <div className="card">
          <div className="card-head"><div><h2>Till sessions</h2><p>Who opened and closed the till, from the till’s own log.</p></div></div>
          <div className="table-wrap"><table>
            <thead><tr><th>Opened</th><th>Closed</th><th>Logged in</th><th>Closed by</th><th className="r">Cash</th><th className="r">Card</th><th className="r">Returns</th></tr></thead>
            <tbody>{st.lastShifts.map((s) => <tr key={s.uno}><td>{when(s.start)}</td><td>{s.end ? when(s.end) : <span className="pill ok">open now</span>}</td><td>{who(s.user)}</td><td>{s.closedBy != null ? who(s.closedBy) : '–'}</td>
              <td className="r num">{money2(s.cash)}</td><td className="r num">{money2(s.card)}</td><td className="r num" style={s.returns ? { color: 'var(--bad-text)' } : null}>{s.returns ? money2(s.returns) : '–'}</td></tr>)}</tbody>
          </table></div>
        </div>
      )}

      {d.users.length > 0 && (
        <div className="card stack">
          <div className="card-head"><div><h2>Till logins</h2><p>The till records a login number, not a name. Write who uses each login so the reports and emails show the name.</p></div></div>
          <div className="form-grid">{d.users.map((u) => <label key={u} className="field"><span>Till user {u}</span><input value={names[u] || ''} maxLength={60} onChange={(e) => setNames({ ...names, [u]: e.target.value })} placeholder="e.g. Jawad" /></label>)}</div>
          <div><button className="btn primary" onClick={async () => { setMsg(''); try { await api('till-checks/users', { method: 'PUT', body: { names } }); setMsg('Saved.'); load(); } catch (x) { setErr(x.message); } }}>Save names</button></div>
        </div>
      )}
      {d.upload && <p className="muted" style={{ fontSize: 12.5 }}>Last till upload {new Date(d.upload.uploadedAt).toLocaleString('en-GB')} from {d.upload.name || 'the POS computer'}{d.upload.folder ? ` · ${d.upload.folder}` : ''}.</p>}
    </div>
  );
}
