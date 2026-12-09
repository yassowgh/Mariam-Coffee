import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api.js';
import { longDate, money2 } from '../format.js';

// To fix: Drive documents with no cost, and expenses sheet rows that need a person. Owner, managers and the accountant
// can fix each one here or leave a comment (the others get an email).
const DOC = { no_cost: ['bad', 'No matching cost'], unclear: ['bad', 'Not read clearly'], error: ['bad', 'Could not be read'] };
const ROW = { check: ['bad', 'Several costs could match'], incomplete: ['bad', 'Incomplete in the sheet'], unmapped: ['bad', 'Category / account not linked'] };
const dir = (t) => (/[؀-ۿ]/.test(t || '') ? 'rtl' : 'ltr');
const stamp = (iso) => (iso ? `${longDate(iso.slice(0, 10))} ${new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : '');

export default function Issues() {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState('');
  const [show, setShow] = useState('all');
  const load = () => api('issues').then(setD).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);
  const notes = useMemo(() => {
    const m = {};
    for (const n of d?.notes || []) (m[`${n.kind}:${n.ref}`] ||= []).push(n);
    return m;
  }, [d]);
  if (err) return <div className="banner bad"><span>{err}</span></div>;
  if (!d) return <div className="card"><p className="muted" style={{ margin: 0 }}>Loading…</p></div>;
  const act = async (label, fn) => {
    setBusy(label); setMsg(null);
    try { const r = await fn(); setMsg({ ok: true, text: r || 'Done.' }); await load(); } catch (x) { setMsg({ ok: false, text: x.message }); } finally { setBusy(''); }
  };
  const p = { costs: d.costs, notes, busy, act };
  const topay = d.topay || [];
  const total = d.docs.length + d.rows.length + topay.length;
  return (
    <div className="stack">
      <div className="card">
        <h2>To fix</h2>
        <p className="muted" style={{ marginTop: 4 }}>Invoices and payment slips from the Google Drive folder that are not matched to a cost, and rows of the expenses sheet that need a person. Fix one here, or write a comment: the owner, managers and the accountant get it by email. A fixed item leaves this list.</p>
        <div className="seg" role="group" aria-label="Show">
          {[['all', `All (${total})`], ['docs', `Documents (${d.docs.length})`], ['rows', `Sheet rows (${d.rows.length})`], ['topay', `To pay rows (${topay.length})`], ['fixed', `Recently fixed (${d.fixed.length})`]].map(([k, l]) => <button key={k} aria-pressed={show === k} onClick={() => setShow(k)}>{l}</button>)}
        </div>
        {msg && <div className={'banner ' + (msg.ok ? 'ok' : 'bad')} style={{ marginTop: 8 }}><span>{msg.text}</span></div>}
      </div>
      {show !== 'fixed' && !total && <div className="card"><p className="muted" style={{ margin: 0 }}>Nothing to fix. ✓</p></div>}
      {(show === 'all' || show === 'docs') && d.docs.map((x) => <DocCard key={x.file_id} x={x} {...p} />)}
      {(show === 'all' || show === 'rows') && d.rows.map((r) => <RowCard key={r.key} r={r} {...p} />)}
      {(show === 'all' || show === 'topay') && topay.map((r) => <ToPayCard key={r.key} r={r} {...p} />)}
      {show === 'fixed' && (!d.fixed.length ? <div className="card"><p className="muted" style={{ margin: 0 }}>Nothing with comments was fixed in the last 14 days.</p></div> : (
        <div className="card"><div className="table-wrap"><table>
          <thead><tr><th>Item</th><th>What happened</th><th>Last comment</th></tr></thead>
          <tbody>{d.fixed.map((f) => <tr key={f.kind + f.ref}><td dir={dir(f.name)}>{f.name}</td><td className="wrap-text">{f.detail || '–'}</td><td>{stamp(f.at)}</td></tr>)}</tbody>
        </table></div></div>
      ))}
    </div>
  );
}

/** Costs close to a date and amount: nearest date window first, then closest amount. */
function nearCosts(costs, date, amount) {
  const t = date ? Date.parse(date) : null;
  return costs.filter((c) => !t || Math.abs(Date.parse(c.date) - t) <= 20 * 86400e3)
    .sort((a, b) => (amount ? Math.abs(a.amount - amount) - Math.abs(b.amount - amount) : 0)).slice(0, 40);
}

function CostPicker({ list, value, onChange }) {
  return (
    <select className="cell-input" style={{ maxWidth: 320 }} value={value} onChange={(e) => onChange(e.target.value)} aria-label="Cost">
      <option value="">Choose a cost…</option>
      {list.map((c) => <option key={c.id} value={c.id}>#{c.id} · {c.date} · {money2(c.amount)} · {(c.name || c.category || '').slice(0, 34)}</option>)}
    </select>
  );
}

function DocCard({ x, costs, notes, busy, act }) {
  const [pick, setPick] = useState('');
  const list = nearCosts(costs, x.invoice_date, x.total);
  const st = DOC[x.status] || ['', x.status];
  return (
    <div className="card stack" style={{ gap: 8 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between' }}>
        <div><span className="pill">Document</span> <b>{x.link ? <a href={x.link} target="_blank" rel="noreferrer">{x.folder}{x.name}</a> : x.name}</b></div>
        <span className={'pill ' + st[0]}>{st[1]}</span>
      </div>
      <div className="muted" style={{ fontSize: 13.5 }}>{[x.supplier, x.invoice_date && longDate(x.invoice_date), x.total != null && money2(x.total)].filter(Boolean).join(' · ') || 'Nothing read from it yet.'}</div>
      {x.detail && <div className="wrap-text" style={{ fontSize: 13.5 }}>{x.detail}</div>}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <CostPicker list={list} value={pick} onChange={setPick} />
        <button className="btn small" disabled={!pick || !!busy} onClick={() => act('attach', async () => { const r = await api('issues/doc/' + encodeURIComponent(x.file_id), { method: 'POST', body: { expense_id: pick } }); return r.proofOnly ? `Attached to cost #${pick} as proof. It was not read clearly, so add its items to the stock by hand if it has any.` : `Attached to cost #${pick}.`; })}>Attach to this cost</button>
        <button className="btn small ghost" disabled={!!busy} onClick={() => act('ignore', async () => { await api('issues/doc/' + encodeURIComponent(x.file_id), { method: 'POST', body: { ignore: true } }); return 'Marked as not a cost document.'; })}>Not a cost document</button>
      </div>
      <Notes kind="doc" id={x.file_id} list={notes['doc:' + x.file_id]} busy={busy} act={act} />
    </div>
  );
}

function RowCard({ r, costs, notes, busy, act }) {
  const [pick, setPick] = useState('');
  const ids = [...(r.detail || '').matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
  const list = nearCosts(costs, r.date, r.amount);
  const st = ROW[r.status] || ['', r.status];
  const row = (body, label) => act(label, async () => { await api('issues/row/' + encodeURIComponent(r.key), { method: 'POST', body }); return label; });
  return (
    <div className="card stack" style={{ gap: 8 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between' }}>
        <div><span className="pill">Sheet row {r.row_no}</span> <b dir={dir(r.description || r.category)}>{r.description || r.category || '–'}</b></div>
        <span className={'pill ' + st[0]}>{st[1]}</span>
      </div>
      <div className="muted" style={{ fontSize: 13.5 }}>
        {[r.date ? longDate(r.date) : 'no date', r.category, r.method || 'no payment method', r.amount != null ? money2(r.amount) : r.usd ? `$${r.usd} (no TL amount)` : 'no amount'].filter(Boolean).join(' · ')}
      </div>
      {r.detail && <div className="wrap-text" style={{ fontSize: 13.5 }}>{r.detail}</div>}
      {r.status === 'incomplete' && <div className="muted" style={{ fontSize: 13 }}>Complete this row in the expenses sheet; it is read again within the hour.</div>}
      {r.status === 'unmapped' && <div className="muted" style={{ fontSize: 13 }}>Link its category or payment method in Accounting → Reconciliation → Categories & accounts (accountant or owner).</div>}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        {r.status === 'check' && ids.map((id) => <button key={id} className="btn small" disabled={!!busy} onClick={() => row({ action: 'link', expense_id: id }, `Linked to cost #${id}.`)}>It is #{id}</button>)}
        {r.status === 'check' && <button className="btn small" disabled={!!busy} onClick={() => row({ action: 'new' }, 'New cost made.')}>New cost</button>}
        <CostPicker list={list} value={pick} onChange={setPick} />
        <button className="btn small" disabled={!pick || !!busy} onClick={() => row({ action: 'link', expense_id: pick }, `Linked to cost #${pick}.`)}>It is this cost</button>
        <button className="btn small ghost" disabled={!!busy} onClick={() => row({ action: 'ignore' }, 'Marked as not a cost.')}>Not a cost</button>
      </div>
      <Notes kind="row" id={r.key} list={notes['row:' + r.key]} busy={busy} act={act} />
    </div>
  );
}

function ToPayCard({ r, notes, busy, act }) {
  return (
    <div className="card stack" style={{ gap: 8 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between' }}>
        <div><span className="pill">“To pay” row {r.row_no}</span> <b dir={dir(r.description || r.category)}>{r.description || r.category || '–'}</b></div>
        <span className="pill bad">{r.status === 'incomplete' ? 'Needs a TL amount' : 'Category not linked'}</span>
      </div>
      <div className="muted" style={{ fontSize: 13.5 }}>{[r.date ? longDate(r.date) : 'no date', r.category, r.method, r.amount != null ? money2(r.amount) : r.usd ? `$${r.usd}` : 'no amount', r.notes].filter(Boolean).join(' · ')}</div>
      {r.detail && <div className="wrap-text" style={{ fontSize: 13.5 }}>{r.detail}</div>}
      <div className="muted" style={{ fontSize: 13 }}>Fix it in the “to pay” tab of the sheet; it is read again within the hour (or Money → To pay → Sync now).</div>
      <div><button className="btn small ghost" disabled={!!busy} onClick={() => act('ignore', async () => { await api('issues/topay/' + encodeURIComponent(r.key), { method: 'POST', body: { action: 'ignore' } }); return 'Marked as not a bill.'; })}>Not a bill</button></div>
      <Notes kind="topay" id={r.key} list={notes['topay:' + r.key]} busy={busy} act={act} />
    </div>
  );
}

function Notes({ kind, id, list = [], busy, act }) {
  const [text, setText] = useState('');
  return (
    <div style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
      {list.map((n) => (
        <div key={n.id} style={{ fontSize: 13.5, marginBottom: 6 }}>
          <b>{n.user_name}</b> <span className="faint" style={{ fontSize: 12 }}>{stamp(n.at)}</span>
          <div className="wrap-text" dir={dir(n.text)}>{n.text}</div>
        </div>
      ))}
      <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
        <textarea className="cell-input" rows={1} style={{ flex: 1, minHeight: 34, resize: 'vertical' }} placeholder="Comment or question…" value={text} onChange={(e) => setText(e.target.value)} aria-label="Comment" />
        <button className="btn small" disabled={!text.trim() || !!busy} onClick={() => act('note', async () => { const r = await api('issues/note', { method: 'POST', body: { kind, ref: id, text } }); setText(''); return `Comment saved${r.emailed ? `, emailed to ${r.emailed}` : ''}.`; })}>Comment</button>
      </div>
    </div>
  );
}
