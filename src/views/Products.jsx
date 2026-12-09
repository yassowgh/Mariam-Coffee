import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api.js';
import { groupList, groupOf } from '../lib/productGroups.js';
import { monthDays, productMonthPivot, productRows } from '../lib/aggregate.js';
import DataTable from '../components/DataTable.jsx';
import ItemPicker from '../components/ItemPicker.jsx';
import { dec1, int, longDate, money, money2, monthLabel, pct, shortDate, signedMoney } from '../format.js';
import { ChangeCell, amountLabel, marginFmt } from './common.jsx';

export default function Products({ ctx }) {
  const [mode, setMode] = useState('summary');
  // product groups (Coffee drinks, Desserts…): automatic, with the changes people saved on the server
  const [gcfg, setGcfg] = useState(null);
  const [group, setGroup] = useState('');
  const [editGroups, setEditGroups] = useState(false);
  useEffect(() => { api('product-groups').then(setGcfg).catch(() => setGcfg({ map: {}, readOnly: true })); }, []);
  const groups = groupList(gcfg);
  const gctx = { gcfg, group, setGroup, groups };
  return (
    <div className="card">
      <div className="card-head">
        <div>
          <h2>Product sales</h2>
          <p>Every product total adds up exactly to the invoice totals. Invoice discounts are shared across the lines of each invoice for the Net figure. Click a product, or search for one, to track it month by month.</p>
        </div>
        <ItemPicker model={ctx.model} onPick={ctx.openProduct} label="Track an item" />
        <div className="seg" role="group" aria-label="View">
          <button aria-pressed={mode === 'summary'} onClick={() => setMode('summary')}>Summary</button>
          <button aria-pressed={mode === 'groups'} onClick={() => setMode('groups')}>By group</button>
          <button aria-pressed={mode === 'amount'} onClick={() => setMode('amount')}>Amount by month</button>
          <button aria-pressed={mode === 'qty'} onClick={() => setMode('qty')}>Quantity by month</button>
          {ctx.model.hasCosts && <button aria-pressed={mode === 'profit'} onClick={() => setMode('profit')}>Gross profit by month</button>}
        </div>
      </div>
      {mode !== 'groups' && mode !== 'summary' ? null : (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', margin: '4px 0 10px' }}>
          {mode === 'summary' && <select className="cell-input" style={{ maxWidth: 220 }} value={group} onChange={(e) => setGroup(e.target.value)} aria-label="Group">
            <option value="">All groups</option>{groups.map((g) => <option key={g} value={g}>{g}</option>)}</select>}
          {gcfg && !gcfg.readOnly && <button className="btn small" onClick={() => setEditGroups(!editGroups)}>{editGroups ? 'Close the groups' : '✎ Change groups'}</button>}
        </div>
      )}
      {editGroups && <GroupEditor ctx={ctx} gctx={gctx} onSaved={(c) => { setGcfg(c); }} />}
      {mode === 'summary' ? <Summary ctx={ctx} gctx={gctx} />
        : mode === 'groups' ? <GroupSummary ctx={ctx} gctx={gctx} onOpen={(g) => { setGroup(g); setMode('summary'); }} />
        : <Pivot ctx={ctx} qty={mode === 'qty'} profit={mode === 'profit' && ctx.model.hasCosts} />}
    </div>
  );
}

function Summary({ ctx, gctx }) {
  const { model, invs, prevInvs, basis, prevFrom, prevTo, openProduct } = ctx;
  const all = useMemo(() => productRows(model, invs, prevInvs, basis).map((r) => ({ ...r, group: groupOf(gctx.gcfg, r.key, r.name) })), [model, invs, prevInvs, basis, gctx.gcfg]);
  const rows = useMemo(() => {
    const list = gctx.group ? all.filter((r) => r.group === gctx.group) : all;
    // shares within the chosen group
    const tot = list.reduce((t, r) => t + r.amount, 0);
    return gctx.group ? list.map((r) => ({ ...r, share: tot ? r.amount / tot : 0 })) : list;
  }, [all, gctx.group]);
  const columns = [
    { key: 'rank', label: '#', align: 'r' },
    { key: 'name', label: 'Product', name: true, render: (r) => <span title={r.name}>{r.name}{r.unallocated && <span className="pill warn" style={{ marginLeft: 6 }}>see Reconciliation</span>}</span> },
    { key: 'group', label: 'Group' },
    { key: 'qty', label: 'Qty', align: 'r', fmt: dec1, total: 'sum' },
    { key: 'orderCount', label: 'Orders', align: 'r', fmt: int, title: 'Orders containing this product' },
    { key: 'amount', label: amountLabel(basis), align: 'r', fmt: money, total: 'sum', csv: (r) => r.amount.toFixed(2) },
    { key: 'share', label: 'Share', align: 'r', fmt: (v) => pct(v), total: 'sum', csv: (r) => (r.share * 100).toFixed(2) },
    { key: 'gross', label: 'Gross', align: 'r', fmt: money, total: 'sum', csv: (r) => r.gross.toFixed(2) },
    { key: 'disc', label: 'Discount share', align: 'r', fmt: money, total: 'sum', csv: (r) => r.disc.toFixed(2) },
    { key: 'net', label: 'Net', align: 'r', fmt: money, total: 'sum', csv: (r) => r.net.toFixed(2) },
    { key: 'avgPrice', label: 'Avg price', align: 'r', fmt: money2, csv: (r) => r.avgPrice.toFixed(2) },
    ...(model.hasCosts ? [
      { key: 'unitCost', label: 'Unit cost', align: 'r', fmt: (v) => (v == null ? '–' : money2(v)), title: 'From the cost sheet or your own entry' },
      { key: 'profit', label: 'Gross profit', align: 'r', fmt: (v) => (v == null ? '–' : money(v)), total: 'sum', csv: (r) => (r.profit == null ? '' : r.profit.toFixed(2)) },
      { key: 'margin', label: 'Margin %', align: 'r', fmt: marginFmt, csv: (r) => (r.margin == null ? '' : (r.margin * 100).toFixed(2)) },
    ] : []),
    { key: 'prevAmount', label: `Prev (${shortDate(prevFrom)}–${shortDate(prevTo)})`, align: 'r', fmt: money, total: 'sum', csv: (r) => (r.prevAmount ?? 0).toFixed(2) },
    { key: 'delta', label: 'Change TL', align: 'r', fmt: signedMoney, total: 'sum', cls: (r) => (r.delta > 0 ? 'up' : r.delta < 0 ? 'down' : ''), csv: (r) => (r.delta ?? 0).toFixed(2) },
    { key: 'change', label: 'Change %', align: 'r', render: (r) => (r.prevAmount ? <ChangeCell v={r.change} /> : <span className="faint">new</span>), csv: (r) => (r.change == null ? '' : (r.change * 100).toFixed(2)) },
    { key: 'lastDate', label: 'Last sold', fmt: (v) => (v ? longDate(v) : '–') },
  ];
  return (
    <DataTable columns={columns} rows={rows} defaultSort={{ key: 'amount', dir: 'desc' }}
      filters={{ search: 'name', orders: 'orderCount', amount: 'amount', amountLabel: amountLabel(basis) }}
      exportName="product-sales" onRowClick={(r) => openProduct(r.key)} footerNote="click a product for details" />
  );
}

function Pivot({ ctx, qty, profit }) {
  const { model, invs, basis, filters, openProduct } = ctx;
  const pivotBasis = profit ? 'profit' : basis;
  const { months, rows } = useMemo(() => productMonthPivot(model, invs, pivotBasis), [model, invs, pivotBasis]);
  // forecast for a month that is still running at the end of the data (same idea as the owner's Excel)
  const lastM = months[months.length - 1];
  const lastDay = model.maxDate;
  const running = lastM && lastDay.startsWith(lastM) && filters.to >= lastDay && Number(lastDay.slice(8)) < monthDays(lastM);
  const factor = running ? monthDays(lastM) / Number(lastDay.slice(8)) : null;
  const data = useMemo(() => rows.map((r) => {
    const o = { key: r.key, name: r.name, total: qty ? r.totalQty : r.total };
    for (const m of months) o[m] = (qty ? r['q' + m] : r[m]) || 0;
    if (running) o.forecast = o[lastM] * factor;
    if (months.length >= 2) {
      // skip the comparison when the earlier month is only partly inside the selected dates
      const prevM = months[months.length - 2];
      const prevPartial = filters.from > prevM + '-01';
      const a = o[prevM], b = running ? o.forecast : o[lastM];
      o.trend = a && !prevPartial ? (b - a) / a : null;
    }
    return o;
  }), [rows, months, qty, running, factor, lastM]);
  const fmt = qty ? dec1 : money;
  const columns = [
    { key: 'name', label: 'Product', name: true, render: (r) => <span title={r.name}>{r.name}</span> },
    ...months.map((m) => ({ key: m, label: monthLabel(m), align: 'r', fmt, total: 'sum', csv: (r) => r[m].toFixed(2) })),
    ...(running ? [{ key: 'forecast', label: `${monthLabel(lastM).slice(0, 3)} forecast`, align: 'r', fmt, total: 'sum', title: `Month-to-date × ${monthDays(lastM)} / ${Number(lastDay.slice(8))} days`, csv: (r) => r.forecast.toFixed(2) }] : []),
    ...(months.length >= 2 ? [{ key: 'trend', label: 'Last vs prev month', align: 'r', render: (r) => <ChangeCell v={r.trend} />, csv: (r) => (r.trend == null ? '' : (r.trend * 100).toFixed(2)), title: running ? 'Forecast of the running month vs the previous month' : 'Last month vs the one before' }] : []),
    { key: 'total', label: 'Total', align: 'r', fmt, total: 'sum', csv: (r) => r.total.toFixed(2) },
  ];
  return (
    <DataTable columns={columns} rows={data} defaultSort={{ key: 'total', dir: 'desc' }}
      filters={{ search: 'name', amount: 'total', amountLabel: qty ? 'Total qty' : profit ? 'Total gross profit' : 'Total' }}
      exportName={qty ? 'product-quantity-by-month' : profit ? 'product-gross-profit-by-month' : 'product-sales-by-month'}
      onRowClick={(r) => openProduct(r.key)} pageSize={400}
      footerNote={`${qty ? 'quantities' : amountLabel(pivotBasis).toLowerCase()} per month${profit ? ' (items without a cost show 0)' : ''}`} />
  );
}

/** Sales per product group (Coffee drinks, Desserts…) for the selected dates, compared with the period before. */
function GroupSummary({ ctx, gctx, onOpen }) {
  const { model, invs, prevInvs, basis, prevFrom, prevTo } = ctx;
  const rows = useMemo(() => {
    const m = new Map();
    for (const r of productRows(model, invs, prevInvs, basis)) {
      const g = groupOf(gctx.gcfg, r.key, r.name);
      const o = m.get(g) || { key: g, name: g, items: 0, qty: 0, orderCount: 0, amount: 0, gross: 0, net: 0, profit: 0, costed: 0, prevAmount: 0 };
      if (r.amount || r.qty) o.items++;
      o.qty += r.qty; o.amount += r.amount; o.gross += r.gross; o.net += r.net; o.prevAmount += r.prevAmount || 0;
      if (r.profit != null) { o.profit += r.profit; o.costed += r.net; }
      m.set(g, o);
    }
    const tot = [...m.values()].reduce((t, o) => t + o.amount, 0);
    return [...m.values()].map((o) => ({ ...o, share: tot ? o.amount / tot : 0, delta: o.amount - o.prevAmount, change: o.prevAmount ? (o.amount - o.prevAmount) / o.prevAmount : null,
      margin: o.costed ? o.profit / o.costed : null, avg: o.qty ? o.amount / o.qty : 0 })).filter((o) => o.amount || o.prevAmount);
  }, [model, invs, prevInvs, basis, gctx.gcfg]);
  const columns = [
    { key: 'name', label: 'Group', render: (r) => <button className="linklike" onClick={() => onOpen(r.key)}>{r.name}</button>, csv: (r) => r.name },
    { key: 'items', label: 'Products sold', align: 'r', fmt: int, total: 'sum' },
    { key: 'qty', label: 'Qty', align: 'r', fmt: dec1, total: 'sum' },
    { key: 'amount', label: amountLabel(basis), align: 'r', fmt: money, total: 'sum', csv: (r) => r.amount.toFixed(2) },
    { key: 'share', label: 'Share', align: 'r', fmt: (v) => pct(v), total: 'sum', csv: (r) => (r.share * 100).toFixed(2) },
    { key: 'avg', label: 'Avg per item', align: 'r', fmt: money2, csv: (r) => r.avg.toFixed(2) },
    ...(model.hasCosts ? [{ key: 'margin', label: 'Margin %', align: 'r', fmt: marginFmt, csv: (r) => (r.margin == null ? '' : (r.margin * 100).toFixed(2)) }] : []),
    { key: 'prevAmount', label: `Prev (${shortDate(prevFrom)}–${shortDate(prevTo)})`, align: 'r', fmt: money, total: 'sum', csv: (r) => r.prevAmount.toFixed(2) },
    { key: 'delta', label: 'Change TL', align: 'r', fmt: signedMoney, total: 'sum', cls: (r) => (r.delta > 0 ? 'up' : r.delta < 0 ? 'down' : ''), csv: (r) => r.delta.toFixed(2) },
    { key: 'change', label: 'Change %', align: 'r', render: (r) => (r.prevAmount ? <ChangeCell v={r.change} /> : <span className="faint">new</span>), csv: (r) => (r.change == null ? '' : (r.change * 100).toFixed(2)) },
  ];
  return <DataTable columns={columns} rows={rows} defaultSort={{ key: 'amount', dir: 'desc' }} exportName="sales-by-group" footerNote="click a group to see its products" />;
}

/** Change the group of products, add or rename groups (saved for everyone). */
function GroupEditor({ ctx, gctx, onSaved }) {
  const { model, invs, prevInvs, basis } = ctx;
  const products = useMemo(() => productRows(model, invs, prevInvs, basis), [model, invs, prevInvs, basis]);
  const [groups, setGroups] = useState(gctx.groups);
  const [changes, setChanges] = useState({});
  const [rename, setRename] = useState({});
  const [q, setQ] = useState('');
  const [show, setShow] = useState('');
  const [newGroup, setNewGroup] = useState('');
  const [msg, setMsg] = useState(null);
  const cur = (r) => changes[r.key] ?? groupOf(gctx.gcfg, r.key, r.name);
  const list = products.filter((r) => (!q || r.name.toLowerCase().includes(q.toLowerCase())) && (!show || cur(r) === show));
  async function save() {
    try {
      const names = groups.map((g) => rename[g] || g);
      const c = await api('product-groups', { method: 'PUT', body: { groups: names, map: changes, rename } });
      onSaved(c); setChanges({}); setRename({}); setGroups(c.groups); setMsg({ ok: true, text: 'Saved for everyone.' });
    } catch (x) { setMsg({ ok: false, text: x.message }); }
  }
  return (
    <div className="card stack" data-no-tools="" style={{ margin: '0 0 12px' }}>
      <b>Groups</b>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>Every product has a group chosen automatically from its name; change any of them here. Rename a group by typing a new name; add your own groups.</p>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {groups.map((g) => <input key={g} className="cell-input" style={{ width: 170 }} value={rename[g] ?? g} onChange={(e) => setRename({ ...rename, [g]: e.target.value })} aria-label={`Rename ${g}`} />)}
        <input className="cell-input" style={{ width: 170 }} placeholder="New group…" value={newGroup} onChange={(e) => setNewGroup(e.target.value)} />
        <button className="btn small" disabled={!newGroup.trim()} onClick={() => { setGroups([...groups, newGroup.trim()]); setNewGroup(''); }}>Add</button>
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <input className="cell-input" placeholder="Search products…" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 240 }} />
        <select className="cell-input" style={{ maxWidth: 220 }} value={show} onChange={(e) => setShow(e.target.value)}><option value="">All groups</option>{groups.map((g) => <option key={g} value={g}>{g}</option>)}</select>
      </div>
      <div className="table-wrap" style={{ maxHeight: 420, overflow: 'auto' }}><table>
        <thead><tr><th>Product</th><th>Group</th></tr></thead>
        <tbody>{list.map((r) => <tr key={r.key}><td>{r.name}</td><td>
          <select className="cell-input" value={cur(r)} onChange={(e) => setChanges({ ...changes, [r.key]: e.target.value })}>{[...new Set([...groups, cur(r)])].map((g) => <option key={g} value={g}>{g}</option>)}</select>
          {changes[r.key] && <span className="pill" style={{ marginInlineStart: 6 }}>changed</span>}</td></tr>)}</tbody>
      </table></div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}><button className="btn primary" onClick={save}>Save the groups</button>
        <span className="muted" style={{ fontSize: 12.5 }}>{Object.keys(changes).length} product{Object.keys(changes).length === 1 ? '' : 's'} changed</span></div>
      {msg && <div className={'banner ' + (msg.ok ? 'ok' : 'bad')}><span>{msg.text}</span></div>}
    </div>
  );
}
