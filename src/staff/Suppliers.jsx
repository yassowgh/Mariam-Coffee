import { useEffect, useState } from 'react';
import { api, hasRole } from '../lib/api.js';
import { longDate, money2 } from '../format.js';

// Money → Suppliers: who we buy from, what we bought, what we still owe. Accountant, manager and owner can add and edit.
const dir = (t) => (/[؀-ۿ]/.test(t || '') ? 'rtl' : 'ltr');
const FIELDS = [['name', 'Name / company'], ['code', 'Code (e.g. APP-07)'], ['category', 'What they supply'], ['phone', 'Phone'],
  ['pay_from', 'Company that pays them'], ['terms', 'Payment terms (e.g. 15 days)'], ['statement_link', 'Statement / invoices link (Drive)'],
  ['match', 'Match words (find their costs by these words, comma-separated)'], ['notes', 'Notes']];

export default function Suppliers({ user }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState('');
  const [open, setOpen] = useState(null);
  const [edit, setEdit] = useState(null);
  const [q, setQ] = useState('');
  const owner = hasRole(user, 'owner');
  const load = () => api('suppliers').then(setD).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);
  const act = async (label, fn) => { setBusy(label); setMsg(null); try { const r = await fn(); setMsg({ ok: true, text: r || 'Done.' }); await load(); } catch (x) { setMsg({ ok: false, text: x.message }); } finally { setBusy(''); } };
  if (err) return <div className="banner bad"><span>{err}</span></div>;
  if (!d) return <div className="card"><p className="muted" style={{ margin: 0 }}>Loading…</p></div>;
  const list = d.suppliers.filter((s) => !q || [s.name, s.code, s.category].join(' ').toLowerCase().includes(q.toLowerCase()));
  const imp = d.import;
  const owedTotal = d.suppliers.reduce((t, s) => t + s.owed + (s.opening_balance || 0), 0);
  const sync = () => act('Syncing…', async () => { const r = await api('suppliers/import', { method: 'POST' }); return `Sheet read: ${r.suppliers} new suppliers, ${r.items} new item prices${r.updated ? `, ${r.updated} updated` : ''}.`; });
  return (
    <div className="stack">
      <div className="card">
        <div className="card-head"><div><h2>Suppliers</h2>
          <p>Who we buy from. Their purchases and what we owe come from the costs on this site (a cost is theirs when it is linked to them, or its payee or name contains one of their match words).</p></div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button className="btn primary" onClick={() => setEdit({})}>＋ Add a supplier</button>
            <button className="btn" disabled={!!busy} onClick={sync}>{busy === 'Syncing…' ? busy : '↻ Sync now from the sheet'}</button>
          </div></div>
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>{imp ? (imp.ok ? `Last sync from the sheet: ${longDate(imp.at.slice(0, 10))}. A sync only adds new suppliers and prices; it never changes what you edited here.` : `Last sync failed: ${imp.error}`) : 'Not imported from the sheet yet: press “Sync now from the sheet”.'}
          {owner && imp?.ok && <> · <button className="btn small ghost" disabled={!!busy} onClick={() => confirm('Remove every supplier and item price that came from the sheet? Suppliers added on this site stay.') && act('undo', async () => { const r = await api('suppliers/undo-import', { method: 'POST' }); return `Import undone: ${r.suppliers} suppliers and ${r.items} prices removed.`; })}>Undo the import</button></>}</p>
        {msg && <div className={'banner ' + (msg.ok ? 'ok' : 'bad')} style={{ marginTop: 8 }}><span>{msg.text}</span></div>}
      </div>

      {edit && <SupplierForm s={edit} onClose={() => setEdit(null)} onSaved={(t) => { setEdit(null); setMsg({ ok: true, text: t }); load(); }} />}

      <div className="kpis">
        <div className="card kpi"><div className="label">Suppliers</div><div className="value">{d.suppliers.filter((s) => s.active).length}</div></div>
        <div className="card kpi"><div className="label">Bought (18 months)</div><div className="value">{money2(d.suppliers.reduce((t, s) => t + s.bought, 0))}</div></div>
        <div className="card kpi"><div className="label">We owe</div><div className="value" style={owedTotal ? { color: 'var(--bad-text)' } : null}>{money2(owedTotal)}</div><div className="muted" style={{ fontSize: 12.5 }}>unpaid bills + balances from the sheet</div></div>
      </div>

      <div className="card stack">
        <input className="cell-input" placeholder="Search suppliers…" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 280 }} aria-label="Search" />
        <div className="table-wrap"><table>
          <thead><tr><th>Supplier</th><th>Supplies</th><th>Phone</th><th>Paid by</th><th className="r">Bought</th><th className="r">We owe</th><th>Last purchase</th><th /></tr></thead>
          <tbody>{list.map((s) => {
            const owe = s.owed + (s.opening_balance || 0);
            return (
              <tr key={s.id} style={s.active ? null : { opacity: 0.55 }}>
                <td><b>{s.name}</b>{s.code && <span className="faint" style={{ fontSize: 12 }}> · {s.code}</span>}{s.source === 'sheet' && <span className="pill" style={{ marginInlineStart: 6 }}>from sheet</span>}</td>
                <td dir={dir(s.category)}>{s.category || '–'}</td>
                <td>{s.phone ? <a href={`tel:${s.phone.replace(/\s/g, '')}`}>{s.phone}</a> : '–'}</td>
                <td>{s.pay_from || '–'}</td>
                <td className="r num">{money2(s.bought)}</td>
                <td className="r num" style={owe ? { color: 'var(--bad-text)' } : null}>{money2(owe)}{s.opening_balance ? <div className="faint" style={{ fontSize: 11.5 }}>incl. {money2(s.opening_balance)} from the sheet</div> : null}</td>
                <td>{s.last ? longDate(s.last) : '–'}</td>
                <td style={{ whiteSpace: 'nowrap' }}><button className="btn small" onClick={() => setOpen(open === s.id ? null : s.id)}>{open === s.id ? 'Close' : 'Open'}</button> <button className="btn small ghost" onClick={() => setEdit(s)}>Edit</button></td>
              </tr>
            );
          })}</tbody>
        </table></div>
      </div>
      {open && <SupplierDetail id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function SupplierForm({ s, onClose, onSaved }) {
  const isNew = !s.id;
  const [v, setV] = useState(() => Object.fromEntries(FIELDS.map(([k]) => [k, s[k] || ''])));
  const [err, setErr] = useState('');
  async function save(e) {
    e.preventDefault(); setErr('');
    try {
      if (isNew) await api('suppliers', { method: 'POST', body: v });
      else await api('suppliers/' + s.id, { method: 'PATCH', body: v });
      onSaved(isNew ? `Added ${v.name}.` : `Saved ${v.name}.`);
    } catch (x) { setErr(x.message); }
  }
  async function archive() {
    try { await api('suppliers/' + s.id, { method: 'PATCH', body: { active: !s.active } }); onSaved(s.active ? `${s.name} hidden.` : `${s.name} shown again.`); } catch (x) { setErr(x.message); }
  }
  return (
    <form className="card" onSubmit={save}>
      <div className="card-head"><h2>{isNew ? 'Add a supplier' : `Edit · ${s.name}`}</h2><button type="button" className="btn ghost" onClick={onClose}>Close</button></div>
      <div className="form-grid">
        {FIELDS.map(([k, label]) => <label key={k} className="field" style={k === 'notes' || k === 'match' ? { gridColumn: '1 / -1' } : null}><span>{label}</span><input value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} required={k === 'name'} dir="auto" /></label>)}
      </div>
      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
        <button className="btn primary">Save</button>
        {!isNew && <button type="button" className="btn ghost" onClick={archive}>{s.active ? 'Hide (no longer a supplier)' : 'Show again'}</button>}
      </div>
      {err && <div className="banner bad" style={{ marginTop: 8 }}><span>{err}</span></div>}
    </form>
  );
}

function SupplierDetail({ id, onClose }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [line, setLine] = useState({ item: '', unit: '', qty: '', price: '', date: '' });
  const [linkId, setLinkId] = useState('');
  const load = () => api('suppliers/' + id).then(setD).catch((e) => setErr(e.message));
  useEffect(() => { setD(null); load(); }, [id]);
  if (err) return <div className="banner bad"><span>{err}</span></div>;
  if (!d) return <div className="card"><p className="muted" style={{ margin: 0 }}>Loading…</p></div>;
  const s = d.supplier;
  const unlink = (eid) => api(`suppliers/${id}/link`, { method: 'POST', body: { expense_id: eid, unlink: true } }).then(load).catch((x) => setErr(x.message));
  const addLine = async (e) => { e.preventDefault(); try { await api(`suppliers/${id}/items`, { method: 'POST', body: line }); setLine({ item: '', unit: '', qty: '', price: '', date: '' }); load(); } catch (x) { setErr(x.message); } };
  return (
    <div className="card stack">
      <div className="card-head"><div><h2>{s.name}</h2><p>{[s.category, s.phone, s.pay_from && `paid by ${s.pay_from}`, s.terms].filter(Boolean).join(' · ')}</p></div><button className="btn ghost" onClick={onClose}>Close</button></div>
      {s.statement_link && <p style={{ margin: 0 }}><a href={s.statement_link} target="_blank" rel="noreferrer">📂 Statement and invoices folder</a></p>}
      {s.opening_note && <p className="muted" style={{ margin: 0, fontSize: 13 }}>From the sheet: {s.opening_note}{s.opening_balance ? ` · balance owed then ${money2(s.opening_balance)}` : ''}</p>}
      {s.notes && <p style={{ margin: 0 }} dir="auto">{s.notes}</p>}

      <h3 style={{ margin: '6px 0 0' }}>Purchases and payments ({s.costs.length})</h3>
      {!s.costs.length ? <p className="muted" style={{ margin: 0 }}>No costs found for this supplier. Add match words (Edit) or link costs to them.</p> : (
        <div className="table-wrap"><table>
          <thead><tr><th>Date</th><th>What</th><th>Category</th><th className="r">Amount</th><th>Status</th><th>Paid from</th><th /></tr></thead>
          <tbody>{s.costs.map((e) => <tr key={e.id}>
            <td>{longDate(e.date)}</td><td dir={dir(e.name)}>{e.name}</td><td>{e.category}</td><td className="r num">{money2(e.amount)}</td>
            <td><span className={'pill ' + (e.status === 'paid' ? 'ok' : 'bad')}>{e.status === 'paid' ? 'paid' : `to pay${e.due_date ? ' by ' + e.due_date : ''}`}</span></td>
            <td>{e.account || '–'}</td>
            <td>{e.linked && <button className="btn small ghost" onClick={() => unlink(e.id)}>Unlink</button>}</td>
          </tr>)}</tbody>
        </table></div>
      )}

      <form onSubmit={(e) => { e.preventDefault(); api(`suppliers/${id}/link`, { method: 'POST', body: { expense_id: linkId } }).then(() => { setLinkId(''); load(); }).catch((x) => setErr(x.message)); }} style={{ display: 'flex', gap: 6, alignItems: 'flex-end' }}>
        <label className="field" style={{ maxWidth: 160 }}><span>Link a cost by its number</span><input inputMode="numeric" value={linkId} onChange={(e) => setLinkId(e.target.value.replace(/\D/g, ''))} placeholder="e.g. 245" /></label>
        <button className="btn small" disabled={!linkId}>Link</button>
        <span className="muted" style={{ fontSize: 12.5 }}>The cost number is shown in Costs & invoices → All costs.</span>
      </form>

      <h3 style={{ margin: '6px 0 0' }}>Item prices ({d.items.length + d.invoiceLines.length})</h3>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>From the supplier’s tab in the sheet, the invoices read on this site, and prices typed here. Product costs use the latest price of each item.</p>
      <div className="table-wrap"><table>
        <thead><tr><th>Date</th><th>Item</th><th>Unit</th><th className="r">Qty</th><th className="r">Unit price</th><th className="r">Total</th><th>From</th><th /></tr></thead>
        <tbody>
          {d.items.map((x) => <tr key={'s' + x.id}><td>{x.date ? longDate(x.date) : '–'}</td><td dir={dir(x.item)}>{x.item}</td><td dir="auto">{x.unit || '–'}</td><td className="r num">{x.qty ?? '–'}</td><td className="r num">{x.price != null ? money2(x.price) : '–'}</td><td className="r num">{x.total != null ? money2(x.total) : '–'}</td><td>{x.source === 'sheet' ? 'sheet' : 'typed'}</td>
            <td>{x.source !== 'sheet' && <button className="btn small ghost" onClick={() => api(`suppliers/${id}/items/${x.id}`, { method: 'DELETE' }).then(load)}>✕</button>}</td></tr>)}
          {d.invoiceLines.map((x, i) => <tr key={'i' + i}><td>{x.date ? longDate(x.date) : '–'}</td><td>{x.item}</td><td>{x.unit || '–'}</td><td className="r num">{x.qty ?? '–'}</td><td className="r num">{x.price != null ? money2(x.price) : '–'}</td><td className="r num">{money2(x.total)}</td><td>invoice {x.invoice_no || ''}</td><td /></tr>)}
        </tbody>
      </table></div>
      <form onSubmit={addLine} style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label className="field"><span>Item</span><input value={line.item} onChange={(e) => setLine({ ...line, item: e.target.value })} required dir="auto" /></label>
        <label className="field" style={{ maxWidth: 110 }}><span>Unit</span><input value={line.unit} onChange={(e) => setLine({ ...line, unit: e.target.value })} /></label>
        <label className="field" style={{ maxWidth: 80 }}><span>Qty</span><input inputMode="decimal" value={line.qty} onChange={(e) => setLine({ ...line, qty: e.target.value })} /></label>
        <label className="field" style={{ maxWidth: 110 }}><span>Unit price</span><input inputMode="decimal" value={line.price} onChange={(e) => setLine({ ...line, price: e.target.value })} required /></label>
        <label className="field" style={{ maxWidth: 160 }}><span>Date</span><input type="date" value={line.date} onChange={(e) => setLine({ ...line, date: e.target.value })} /></label>
        <button className="btn">Add a price</button>
      </form>
    </div>
  );
}
