import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { collectTables } from './lib/archive.js';
import { buildModel } from './lib/model.js';
import { checkPassword, loadCosts, loadSaved, saveCosts, saveRemote } from './lib/remote.js';
import { applyCosts, makeCostConfig, parseCostWorkbook, withDefaults } from './lib/costs.js';
import costSheet from './data/costSheet.json';
import { addDays, daysBetween, filterInvoices, mainDiscountKinds, promoTest } from './lib/aggregate.js';
import { longDate } from './format.js';
import { saveBestSellers, saveDemand } from './lib/demand.js';
import Upload from './components/Upload.jsx';
import Header from './components/Header.jsx';
import NetProfit from './views/NetProfit.jsx';
import Statement from './views/Statement.jsx';
import FilterBar from './components/FilterBar.jsx';
import ProductPage from './components/ProductPage.jsx';
import Dashboard from './views/Dashboard.jsx';
import Monthly from './views/Monthly.jsx';
import Daily from './views/Daily.jsx';
import Hourly from './views/Hourly.jsx';
import Products from './views/Products.jsx';
import Orders from './views/Orders.jsx';
import Reconciliation from './views/Reconciliation.jsx';
import Profit from './views/Profit.jsx';
import TableTools from './components/TableTools.jsx';

const TABS = [
  ['dashboard', 'Dashboard'],
  ['monthly', 'Sales per month'],
  ['daily', 'Sales per day'],
  ['hourly', 'Sales per hour'],
  ['products', 'Products'],
  ['orders', 'Orders'],
  ['profit', 'Profit & costs'],
  ['net', 'Net profit'],
  ['statement', 'Financial statement · كشف مالي'],
  ['recon', 'Reconciliation'],
];

/** shell (when signed in): { user, areas, account } from Root.jsx */
export default function App({ shell }) {
  const owner = !!shell?.user?.roles.includes('owner');
  const finance = owner || !!shell?.user?.roles.includes('accountant') || !!shell?.user?.roles.includes('viewer');
  const tabs = finance ? TABS : TABS.filter(([k]) => k !== 'net' && k !== 'statement');
  const [stage, setStage] = useState('upload');
  const [progress, setProgress] = useState({ msg: '', frac: 0 });
  const [error, setError] = useState('');
  const [model, setModel] = useState(null);
  const [fileLabel, setFileLabel] = useState('');
  const [tab, setTab] = useState('dashboard');
  const [filters, setFilters] = useState(null);
  const [product, setProduct] = useState(null);

  // Product pages get a browser history entry, so the back button returns to the report.
  function openProduct(id) {
    const wasOpen = product != null;
    setProduct(id);
    window.scrollTo(0, 0);
    try {
      if (wasOpen) history.replaceState({ product: id }, '', '#item' + id);
      else history.pushState({ product: id }, '', '#item' + id);
    } catch { /* history unavailable (e.g. sandboxed preview) */ }
  }
  function closeProduct() {
    if (history.state && history.state.product != null) history.back();
    else setProduct(null);
  }
  useEffect(() => {
    const onPop = (e) => setProduct(e.state && e.state.product != null ? e.state.product : null);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const [saved, setSaved] = useState(null); // metadata of the dataset stored on the server
  const [notice, setNotice] = useState(null); // { kind: 'ok' | 'bad' | 'info', text }
  const [serverOk, setServerOk] = useState(false); // the site has server storage
  const [costCfg, setCostCfg] = useState(null); // product cost settings (see lib/costs.js)
  const [costVersion, setCostVersion] = useState(0);

  function updateCosts(cfg) {
    setCostCfg(cfg);
    try { localStorage.setItem('mc-costs', JSON.stringify(cfg)); } catch { /* storage unavailable */ }
  }

  // Put unit costs on every sold line whenever the data or the cost settings change.
  useEffect(() => {
    if (!model) return;
    if (costCfg) {
      model.costInfo = { ...applyCosts(model.baseSets, costCfg), cfg: costCfg };
      model.hasCosts = true;
    } else {
      model.hasCosts = false;
      model.costInfo = null;
    }
    model.clearViews();
    setCostVersion((v) => v + 1);
  }, [model, costCfg]);

  // On first open: load the dataset saved on the server, if there is one.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setStage('loading');
      setProgress({ msg: 'Looking for saved data…', frac: 0 });
      const [got, costs] = await Promise.all([
        loadSaved((msg, frac) => !cancelled && setProgress({ msg, frac: frac * 0.1 })),
        loadCosts(),
      ]);
      if (cancelled) return;
      let localCosts = null;
      try { localCosts = JSON.parse(localStorage.getItem('mc-costs') || 'null'); } catch { /* ignore */ }
      // saved settings first, then this browser's copy, then the cost sheet bundled with the app
      setCostCfg(withDefaults(costs || localCosts) || makeCostConfig(costSheet));
      setServerOk(got.available);
      if (!got.file) { setStage('upload'); return; }
      setSaved(got.meta);
      await load([got.file], { fromServer: got.meta });
    })();
    return () => { cancelled = true; };
  }, []);

  /**
   * opts.save + opts.password: replace the saved dataset after a successful load.
   * opts.fromServer: metadata when the files came from the server.
   */
  async function load(files, opts = {}) {
    setError('');
    setNotice(null);
    setStage('loading');
    setProgress({ msg: 'Reading files…', frac: 0.1 });
    const t0 = performance.now();
    try {
      if (opts.save) {
        setProgress({ msg: 'Checking password…', frac: 0.1 });
        await checkPassword(opts.password);
      }
      // a cost sheet (.xlsx) can be dropped together with the database files, or on its own
      const sheets = files.filter((f) => /\.xlsx$/i.test(f.name));
      files = files.filter((f) => !/\.xlsx$/i.test(f.name));
      let costMsg = '';
      if (sheets.length) {
        setProgress({ msg: 'Reading cost sheet…', frac: 0.1 });
        const cfg = makeCostConfig(parseCostWorkbook(new Uint8Array(await sheets[0].arrayBuffer()), sheets[0].name), costCfg);
        updateCosts(cfg);
        costMsg = `Costs loaded from ${sheets[0].name} (${cfg.recipes.length} recipes).`;
        if (opts.save) {
          try { await saveCosts(cfg, opts.password); costMsg += ' Saved for everyone.'; } catch (e) { costMsg += ` NOT saved: ${e.message}`; }
        }
        if (!files.length && model) {
          setNotice({ kind: 'ok', text: costMsg + ' Open “Profit & costs” to review which products are linked.' });
          setStage('ready');
          return;
        }
      }
      const entries = await collectTables(files, (msg, frac) => setProgress({ msg, frac: 0.1 + frac * 0.1 }));
      if (!entries.length) {
        throw new Error('None of the expected tables (Invoices.DB, StockTransDetails.DB, CROldInvoices.DB, CROldDetails.DB) were found in what you uploaded.');
      }
      const m = await buildModel(entries, (msg, frac) => setProgress({ msg, frac: 0.2 + frac * (opts.save ? 0.7 : 0.8) }));
      if (!m.view().invoices.length) throw new Error('The tables were read but contain no sales invoices.');
      const label = opts.fromServer?.name || (files.length === 1 ? files[0].name : `${files.length} files`);
      if (opts.save) {
        setProgress({ msg: 'Saving for everyone…', frac: 0.92 });
        try {
          const meta = await saveRemote(entries, { name: label, from: m.minDate, to: m.maxDate }, opts.password);
          setSaved(meta);
          setNotice({ kind: 'ok', text: `Saved. Everyone opening this site now sees this data (${longDate(m.minDate)} – ${longDate(m.maxDate)}).` });
        } catch (e) {
          setNotice({ kind: 'bad', text: `Shown here but NOT saved: ${e.message}` });
        }
      } else if (!opts.fromServer) {
        setNotice({ kind: 'info', text: 'Viewing these files only in this browser. They were not saved.' });
      }
      if (costMsg) setNotice((n) => ({ kind: n?.kind || 'ok', text: [n?.text, costMsg].filter(Boolean).join(' ') }));
      m.loadMs = Math.round(performance.now() - t0);
      // keep the sales pattern for the automatic schedule up to date
      if (owner || opts.save) { saveDemand(m, opts.password); saveBestSellers(m, opts.password); }
      setModel(m);
      setFilters({ from: addDays(m.maxDate, -29), to: m.maxDate, channel: 'all', basis: 'net', preset: '30', source: m.hasAcc ? 'acc' : 'pos', day: 'business', promo: 'all', profitLine: true, showMA: true, showDow: false });
      setFileLabel(label);
      setTab('dashboard');
      setStage('ready');
    } catch (e) {
      console.error(e);
      setError(e.message || String(e));
      setStage('upload');
    }
  }

  const deferred = useDeferredValue(filters);

  // the model as seen through the chosen source / day boundary
  const vm = useMemo(() => {
    if (!model || !filters) return null;
    const v = model.view(filters.source, filters.day);
    const mainKinds = mainDiscountKinds(v.invoices);
    const invoices = v.invoices.filter(promoTest(filters.promo, mainKinds));
    return { ...model, invoices, allInvoices: v.invoices, mainKinds, minDate: v.minDate, maxDate: v.maxDate, source: v.source, day: v.day };
  }, [model, filters?.source, filters?.day, filters?.promo, costVersion]);
  const deferredVm = useDeferredValue(vm);
  const busy = deferred !== filters || deferredVm !== vm;

  const ctx = useMemo(() => {
    if (!deferredVm || !deferred) return null;
    const model = deferredVm;
    const invs = filterInvoices(model, deferred);
    const len = daysBetween(deferred.from, deferred.to) + 1;
    const prevTo = addDays(deferred.from, -1);
    const prevFrom = addDays(prevTo, -(len - 1));
    const prevInvs = filterInvoices(model, { ...deferred, from: prevFrom, to: prevTo });
    // "Gross profit" needs costs; fall back to sales after discount without them
    const basis = deferred.basis === 'profit' && !model.hasCosts ? 'net' : deferred.basis;
    const f = basis === deferred.basis ? deferred : { ...deferred, basis };
    return {
      model, filters: f, basis, invs, prevInvs, prevFrom, prevTo, len, openProduct,
      setFilter: (patch) => setFilters((cur) => ({ ...cur, ...patch })),
      live: filters, // switches show the current value, not the delayed one
      costs: { cfg: costCfg, update: updateCosts, save: (pw) => saveCosts(costCfg, pw), canSave: serverOk, signedIn: owner, info: model.costInfo },
    };
  }, [deferredVm, deferred, costCfg, serverOk, shell, filters?.profitLine, filters?.showMA, filters?.showDow, product]);

  if (stage !== 'ready') {
    return (
      <>
        <Header areas={shell?.areas} account={shell?.account} />
        <main>
          {stage === 'loading'
            ? <LoadingCard progress={progress} />
            : <Upload onFiles={load} error={error} saved={saved} canSave={serverOk} signedIn={owner} onCancel={model ? () => setStage('ready') : null} />}
        </main>
      </>
    );
  }

  const View = { dashboard: Dashboard, monthly: Monthly, daily: Daily, hourly: Hourly, products: Products, orders: Orders, profit: Profit, net: NetProfit, statement: Statement, recon: Reconciliation }[tab];
  return (
    <>
      <Header
        areas={shell?.areas}
        account={shell?.account}
        subtitle={`${fileLabel} · ${longDate(model.minDate)} – ${longDate(model.maxDate)}${saved ? ` · saved ${new Date(saved.uploadedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}` : ''}`}
        onReset={() => { setError(''); setStage('upload'); }}
        tabs={
          <nav className="tabs" role="tablist" aria-label="Reports">
            {tabs.map(([k, label]) => (
              <button key={k} role="tab" className="tab" aria-selected={tab === k} onClick={() => { setTab(k); if (product != null) closeProduct(); }}>
                {label}
                {k === 'recon' && <ReconBadge model={model} />}
              </button>
            ))}
          </nav>
        }
      />
      <main>
        <TableTools />
        {notice && (
          <div className={'banner ' + notice.kind} role="status">
            <span>{notice.text}</span>
            <button className="btn small ghost" onClick={() => setNotice(null)} aria-label="Dismiss">✕</button>
          </div>
        )}
        <FilterBar model={vm} filters={filters} onChange={setFilters} />
        {filters.promo && filters.promo !== 'all' && (
          <div className="banner info" role="status">
            <span>
              Showing <b>{filters.promo === 'disc' ? 'discounted orders only' : filters.promo === 'full' ? 'full-price orders only' : filters.promo === 'fixed' ? 'orders with a fixed-amount discount only' : filters.promo === 'other' ? 'orders with other (rarely used) discount rates only' : filters.promo === 'p100' ? 'free (100% discount) orders only' : `orders with a ${filters.promo.slice(1)}% discount only`}</b>
              {' '}({vm.invoices.length.toLocaleString()} of {vm.allInvoices.length.toLocaleString()} orders in all loaded data). All reports follow this filter.
            </span>
            <button className="btn small" onClick={() => setFilters({ ...filters, promo: 'all' })}>Show all orders</button>
          </div>
        )}
        {ctx && (product != null
          ? <ProductPage ctx={ctx} id={product} onBack={closeProduct} backLabel={TABS.find(([k]) => k === tab)?.[1] || 'report'} />
          : <View ctx={ctx} />)}
      </main>
      {busy && (
        <div className="busy" role="status" aria-live="polite">
          Recalculating reports…
          <div className="progress"><div /></div>
        </div>
      )}
    </>
  );
}

function ReconBadge({ model }) {
  const ok = model.recon.dailyCheck.failed === 0;
  return <span className={'pill ' + (ok ? 'ok' : 'bad')} style={{ marginLeft: 6 }}>{ok ? '✓' : '!'}</span>;
}


function LoadingCard({ progress }) {
  const pctv = Math.round(progress.frac * 100);
  return (
    <div className="card progress-card" role="status" aria-live="polite">
      <h2 style={{ fontSize: 17 }}>Processing your data…</h2>
      <p className="muted" style={{ margin: '6px 0 0' }}>Everything runs in your browser. Nothing is uploaded or stored.</p>
      <div className="progress" role="progressbar" aria-valuenow={pctv} aria-valuemin={0} aria-valuemax={100}>
        <div style={{ width: pctv + '%' }} />
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
        <span className="muted">{progress.msg}</span>
        <span className="num">{pctv}%</span>
      </div>
    </div>
  );
}
