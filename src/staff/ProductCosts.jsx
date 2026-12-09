import { Fragment, useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api.js';
import { money2, monthLabel } from '../format.js';
import { costsByMonth, exVat } from '../lib/finGroups.js';

// Stock → Product costs: what one of each menu item costs to make.
//   variable cost = recipe ingredients (latest purchase price) + waste % + packaging per item
//   full cost     = variable cost + labour per item + overheads per item (the basis month's salaries and fixed costs ÷ items sold)
const n2 = (v) => (v == null || !Number.isFinite(v) ? '–' : money2(v));
const pct = (v) => (v == null || !Number.isFinite(v) ? '–' : `${(v * 100).toFixed(0)}%`);
const CATS = { coffee: 'Coffee', turkish: 'Turkish coffee & tea', iced: 'Iced & blended', fresh: 'Refreshers & juices', sweet: 'Desserts', savoury: 'Croissants & sandwiches', combo: 'Combos', home: 'Take home', shop: 'Shop', extras: 'Extras', other: 'Other (till only)' };

export default function ProductCosts() {
  const [d, setD] = useState(null);
  const [records, setRecords] = useState(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState(null);
  const [mode, setMode] = useState(() => { try { return localStorage.getItem('mc-pc-mode') || 'variable'; } catch { return 'variable'; } });
  const [open, setOpen] = useState(null);
  const [q, setQ] = useState('');
  const [onlyRecipe, setOnlyRecipe] = useState(true);
  const [edit, setEdit] = useState(false);
  const load = () => api('product-costs').then(setD).catch((e) => setErr(e.message));
  useEffect(() => { load(); api('expenses').then((r) => setRecords(r.records || [])).catch(() => setRecords(false)); }, []); // a manager without finance access: no overheads
  const setModeSaved = (m) => { setMode(m); try { localStorage.setItem('mc-pc-mode', m); } catch { /* ignore */ } };

  const calc = useMemo(() => {
    if (!d) return null;
    const items = new Map(d.items.map((x) => [x.id, x]));
    const s = d.settings;
    const month = records ? costsByMonth(records, [d.basis])[d.basis] : null;
    const salaries = Math.max(d.salary.estimate, d.salary.recorded);
    const overheads = month ? month.groups.fixed - month.fixed.salaries : null;
    const sold = d.soldTotal || 0;
    const labourPer = sold ? salaries / sold : null, overPer = sold && overheads != null ? overheads / sold : null;
    const rows = d.products.map((p) => {
      let ing = 0, missing = 0;
      const lines = p.lines.map((l) => {
        const it = items.get(l.inv_item);
        const per = it?.pack_size > 0 ? 1 / it.pack_size : 1; // stock units per recipe unit
        const pr = d.prices[l.inv_item];
        const cost = pr ? l.qty * per * pr.price : null;
        if (cost == null) missing++; else ing += cost;
        return { ...l, it, unit: it?.use_unit || it?.unit, unitCost: pr ? pr.price * per : null, cost, pr };
      });
      const waste = ing * (s.waste || 0) / 100;
      const pack = s.packaging?.[p.pos_item] ?? s.packCat?.[p.cat] ?? 0;
      const variable = ing + waste + pack;
      const full = variable + (labourPer || 0) + (overPer || 0);
      const cost = mode === 'full' ? full : variable;
      const net = p.price ? exVat(p.price) : null;
      return { ...p, lines, ing, waste, pack, variable, full, cost, missing, net, margin: net ? (net - cost) / net : null, profit: net != null ? net - cost : null };
    });
    return { rows, labourPer, overPer, salaries, overheads, sold };
  }, [d, records, mode]);

  if (err) return <div className="banner bad"><span>{err}</span></div>;
  if (!d || !calc || records === null) return <div className="card"><p className="muted" style={{ margin: 0 }}>Loading…</p></div>;
  const list = calc.rows.filter((r) => (!onlyRecipe || r.lines.length) && (!q || r.name.toLowerCase().includes(q.toLowerCase())));
  const cats = [...new Set(list.map((r) => r.cat))];
  const noPrice = d.items.filter((it) => it.active && !d.prices[it.id] && d.products.some((p) => p.lines.some((l) => l.inv_item === it.id)));
  return (
    <div className="stack">
      <div className="card">
        <div className="card-head"><div><h2>Product costs</h2>
          <p>What one of each menu item costs to make: its recipe (Stock → Stock → Recipes) at the latest purchase prices, plus your assumptions. Margins are on the price without VAT (10%).</p></div>
          <button className="btn" onClick={() => setEdit(!edit)}>{edit ? 'Close the assumptions' : '⚙ Assumptions'}</button></div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <div className="seg" role="group" aria-label="Cost">
            <button aria-pressed={mode === 'variable'} onClick={() => setModeSaved('variable')}>Variable cost</button>
            <button aria-pressed={mode === 'full'} onClick={() => setModeSaved('full')}>Full cost (+ labour & overheads)</button>
          </div>
          <input className="cell-input" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 200 }} aria-label="Search" />
          <label className="check-inline"><input type="checkbox" checked={onlyRecipe} onChange={(e) => setOnlyRecipe(e.target.checked)} /> Only items with a recipe</label>
        </div>
        <p className="muted" style={{ margin: '8px 0 0', fontSize: 13 }}>
          Waste {d.settings.waste || 0}% of ingredients · packaging per item as set in the assumptions.
          {mode === 'full' && <> Labour {n2(calc.labourPer)} and overheads {n2(calc.overPer)} per item: {monthLabel(d.basis)} salaries {n2(calc.salaries)}{d.salary.closed ? '' : ' (estimated from hours)'} and fixed costs without salaries {n2(calc.overheads)}, ÷ {calc.sold.toLocaleString('en-US')} items sold.</>}
        </p>
        {msg && <div className={'banner ' + (msg.ok ? 'ok' : 'bad')} style={{ marginTop: 8 }}><span>{msg.text}</span></div>}
      </div>

      {edit && <Assumptions d={d} onSaved={(t) => { setMsg({ ok: true, text: t }); load(); }} />}

      {noPrice.length > 0 && <div className="banner bad"><span>{noPrice.length} recipe ingredient{noPrice.length === 1 ? ' has' : 's have'} no purchase price yet: {noPrice.slice(0, 8).map((x) => x.name).join(', ')}{noPrice.length > 8 ? '…' : ''}. Their cost counts as 0 until an invoice is read or a price is typed (open a product below).</span></div>}

      <div className="card"><div className="table-wrap"><table>
        <thead><tr><th>Product</th><th className="r">Price</th><th className="r">Without VAT</th><th className="r">Ingredients</th><th className="r">Waste</th><th className="r">Packaging</th>
          {mode === 'full' && <><th className="r">Labour</th><th className="r">Overheads</th></>}<th className="r">Cost</th><th className="r">Profit</th><th className="r">Margin</th><th className="r">Sold ({monthLabel(d.basis).split(' ')[0]})</th></tr></thead>
        <tbody>{cats.map((c) => (
          <Fragment key={c}>
            <tr><td colSpan={mode === 'full' ? 12 : 10} style={{ fontWeight: 650, background: 'var(--surface-2, transparent)' }}>{CATS[c] || c}</td></tr>
            {list.filter((r) => r.cat === c).map((r) => (
              <Fragment key={r.pos_item}>
                <tr>
                  <td><button className="linklike" onClick={() => setOpen(open === r.pos_item ? null : r.pos_item)}>{r.name}</button>{!r.lines.length && <span className="pill" style={{ marginInlineStart: 6 }}>no recipe</span>}{r.missing > 0 && <span className="pill bad" style={{ marginInlineStart: 6 }}>{r.missing} price{r.missing === 1 ? '' : 's'} missing</span>}</td>
                  <td className="r num">{n2(r.price)}</td><td className="r num">{n2(r.net)}</td><td className="r num">{n2(r.ing)}</td><td className="r num">{n2(r.waste)}</td><td className="r num">{n2(r.pack)}</td>
                  {mode === 'full' && <><td className="r num">{n2(calc.labourPer)}</td><td className="r num">{n2(calc.overPer)}</td></>}
                  <td className="r num"><b>{n2(r.cost)}</b></td>
                  <td className="r num" style={r.profit < 0 ? { color: 'var(--bad-text)' } : null}>{n2(r.profit)}</td>
                  <td className="r num" style={r.margin != null && r.margin < 0.5 ? { color: 'var(--bad-text)' } : null}>{pct(r.margin)}</td>
                  <td className="r num">{r.sold ? Math.round(r.sold).toLocaleString('en-US') : '–'}</td>
                </tr>
                {open === r.pos_item && <tr><td colSpan={mode === 'full' ? 12 : 10}><Recipe r={r} onSaved={(t) => { setMsg({ ok: true, text: t }); load(); }} /></td></tr>}
              </Fragment>
            ))}
          </Fragment>
        ))}</tbody>
      </table></div></div>
    </div>
  );
}

function Recipe({ r, onSaved }) {
  const [typed, setTyped] = useState({});
  const [err, setErr] = useState('');
  const save = async (id) => { try { await api('product-costs/price', { method: 'PUT', body: { inv_item: id, price: typed[id] } }); onSaved('Price saved.'); } catch (x) { setErr(x.message); } };
  if (!r.lines.length) return <p className="muted" style={{ margin: 0 }}>No recipe yet: add one in Stock → Stock → Recipes (which stock items, and how much, one {r.name} uses).</p>;
  return (
    <div className="stack" style={{ gap: 6 }}>
      <table><thead><tr><th>Ingredient</th><th className="r">Uses</th><th className="r">Cost per unit</th><th className="r">Cost</th><th>Price from</th><th>Type a price (per stock unit)</th></tr></thead>
        <tbody>{r.lines.map((l) => (
          <tr key={l.inv_item}>
            <td>{l.it?.name || 'removed item'}</td>
            <td className="r num">{l.qty} {l.unit}</td>
            <td className="r num">{l.unitCost != null ? money2(l.unitCost) + ' / ' + l.unit : '–'}</td>
            <td className="r num">{l.cost != null ? money2(l.cost) : <span style={{ color: 'var(--bad-text)' }}>no price</span>}</td>
            <td style={{ fontSize: 12.5, maxWidth: 260, whiteSpace: 'normal' }}>{l.pr ? `${l.pr.date || ''} · ${l.pr.detail}` : '–'}</td>
            <td style={{ whiteSpace: 'nowrap' }}><input className="cell-input" inputMode="decimal" style={{ width: 90 }} placeholder={`TL / ${l.it?.unit || 'unit'}`} value={typed[l.inv_item] ?? ''} onChange={(e) => setTyped({ ...typed, [l.inv_item]: e.target.value })} /> <button className="btn small" disabled={!typed[l.inv_item]} onClick={() => save(l.inv_item)}>Save</button></td>
          </tr>
        ))}</tbody></table>
      {err && <div className="banner bad"><span>{err}</span></div>}
    </div>
  );
}

function Assumptions({ d, onSaved }) {
  const [waste, setWaste] = useState(String(d.settings.waste || 0));
  const [basis, setBasis] = useState(d.settings.basis || 'last');
  const [packCat, setPackCat] = useState(() => ({ ...d.settings.packCat }));
  const [packaging, setPackaging] = useState(() => ({ ...d.settings.packaging }));
  const [err, setErr] = useState('');
  const cats = [...new Set(d.products.map((p) => p.cat))];
  const withRecipe = d.products.filter((p) => p.lines.length);
  const num = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, Number(String(v).replace(',', '.'))]));
  async function save() {
    try { await api('product-costs/settings', { method: 'PUT', body: { waste: Number(waste.replace(',', '.')) || 0, basis, packCat: num(packCat), packaging: num(packaging) } }); onSaved('Assumptions saved.'); } catch (x) { setErr(x.message); }
  }
  return (
    <div className="card stack">
      <h3 style={{ margin: 0 }}>Assumptions</h3>
      <div className="form-grid">
        <label className="field"><span>Waste (% added to the ingredients)</span><input inputMode="decimal" value={waste} onChange={(e) => setWaste(e.target.value)} /></label>
        <label className="field"><span>Labour & overheads from</span><select value={basis} onChange={(e) => setBasis(e.target.value)}><option value="last">Last full month</option><option value="current">This month so far</option></select></label>
      </div>
      <b>Packaging per item (cup, lid, sleeve, bag…), TL</b>
      <div className="form-grid">{cats.map((c) => <label key={c} className="field"><span>{CATS[c] || c} (each)</span><input inputMode="decimal" value={packCat[c] ?? ''} onChange={(e) => setPackCat({ ...packCat, [c]: e.target.value })} placeholder="0" /></label>)}</div>
      <details><summary style={{ cursor: 'pointer', fontWeight: 600 }}>Different packaging for one product</summary>
        <div className="form-grid" style={{ marginTop: 8 }}>{withRecipe.map((p) => <label key={p.pos_item} className="field"><span>{p.name}</span><input inputMode="decimal" value={packaging[p.pos_item] ?? ''} onChange={(e) => setPackaging({ ...packaging, [p.pos_item]: e.target.value })} placeholder={`as ${CATS[p.cat] || p.cat}`} /></label>)}</div>
      </details>
      <div><button className="btn primary" onClick={save}>Save the assumptions</button></div>
      {err && <div className="banner bad"><span>{err}</span></div>}
    </div>
  );
}
