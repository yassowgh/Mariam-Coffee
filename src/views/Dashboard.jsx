import { useMemo } from 'react';
import {
  DOW, addDays, dailyRows, filterInvoices, heatmap, hourOrder, hourlyRows, monthProjection,
  monthlyRows, productRows, runRateFor, summarize, weekdayRows, DAY_START_HOUR,
} from '../lib/aggregate.js';
import { BarLineChart, Heatmap } from '../components/charts.jsx';
import { ChartLineToggles, PAY_SERIES, basisWord as basisWordOf, chartLineFlags, chartLines, marginFmt, payParts, payRows, profitRows, weekdayAverages } from './common.jsx';
import { MENU_CLASSES, menuEngineering, profitRanking } from './Profit.jsx';
import {
  compact, dec1, hourRange, timeLabel, int, longDate, money, money2, monthLabel, pct, shortDate, signedMoney, signedPct,
} from '../format.js';

function Delta({ v, invert }) {
  if (v == null || !Number.isFinite(v)) return <span className="delta faint">–</span>;
  const good = invert ? v < 0 : v > 0;
  return <span className={'delta ' + (v === 0 ? 'faint' : good ? 'up' : 'down')}>{v > 0 ? '▲' : v < 0 ? '▼' : ''} {signedPct(v)}</span>;
}
const change = (a, b) => (b ? (a - b) / b : null);

function Kpi({ label, value, delta, sub, invert }) {
  return (
    <div className="card kpi">
      <div className="label">{label}</div>
      <div className="value">{value}</div>
      <div className="sub">{delta !== undefined && <Delta v={delta} invert={invert} />} {sub}</div>
    </div>
  );
}

export default function Dashboard({ ctx }) {
  const { model, filters, basis, invs, prevInvs, prevFrom, prevTo, openProduct } = ctx;
  const L = model.maxDate;
  const ch = filters.channel;

  const d = useMemo(() => {
    const lf = chartLineFlags(ctx, ctx.len > 190);
    const profitOn = lf.profit;
    const last7 = summarize(filterInvoices(model, { from: addDays(L, -6), to: L, channel: ch }), basis);
    const prev7 = summarize(filterInvoices(model, { from: addDays(L, -13), to: addDays(L, -7), channel: ch }), basis);
    const lastDay = summarize(filterInvoices(model, { from: L, to: L, channel: ch }), basis);
    const lastWeekSameDay = summarize(filterInvoices(model, { from: addDays(L, -7), to: addDays(L, -7), channel: ch }), basis);
    const proj = monthProjection(model, L, basis, ch);
    const lmFirst = addDays(L.slice(0, 7) + '-01', -1).slice(0, 7);
    const lastMonth = summarize(model.invoices.filter((i) => i.month === lmFirst && (ch === 'all' || i.channel === ch)), basis);

    const cur = summarize(invs, basis);
    const prev = summarize(prevInvs, basis);

    // trend: daily (or weekly for long ranges) with 7-day moving average
    const len = ctx.len;
    const withLead = filterInvoices(model, { from: addDays(filters.from, -6), to: filters.to, channel: ch });
    const daily = new Map(dailyRows(withLead, basis).map((r) => [r.key, r]));
    const trend = [];
    if (len <= 190) {
      const vals = [];
      const dowAvg = weekdayAverages([...daily.values()].filter((r) => r.key >= filters.from));
      for (let day = addDays(filters.from, -6); day <= filters.to; day = addDays(day, 1)) {
        const r = daily.get(day);
        vals.push(r ? r.amount : 0);
        if (day < filters.from) continue;
        const win = vals.slice(-7);
        const ma = win.reduce((s, v) => s + v, 0) / win.length;
        const pp = payParts(r);
        const dow = new Date(day + 'T00:00:00Z').getUTCDay();
        const da = dowAvg[dow];
        trend.push({
          key: day, label: shortDate(day), value: r ? r.amount : 0, parts: pp,
          line: lf.ma ? ma : undefined,
          dowAvg: lf.dow && da != null ? da : undefined,
          line2: profitOn ? (r ? r.profit : 0) : undefined,
          title: `${DOW[dow]} ${longDate(day)}`,
          rows: [['Sales', money(r ? r.amount : 0)], ...payRows(pp, r ? r.amount : 0), ...(profitOn ? profitRows(r) : []), ['Orders', int(r ? r.orders : 0)], ['Avg ticket', money2(r ? r.avgTicket : 0)],
            ...(lf.ma ? [['7-day avg', money(ma), 'var(--text)']] : []),
            ...(lf.dow && da != null ? [[`Avg ${DOW[dow]}`, money(da), 'var(--text-3)']] : [])],
        });
      }
    } else {
      const weeks = new Map();
      for (const r of daily.values()) {
        if (r.key < filters.from) continue;
        const dow = (new Date(r.key + 'T00:00:00Z').getUTCDay() + 6) % 7;
        const wk = addDays(r.key, -dow);
        const w = weeks.get(wk) || { amount: 0, orders: 0, days: 0, net: 0, card: 0, cash: 0, account: 0, profit: 0, costedNet: 0 };
        w.amount += r.amount; w.orders += r.orders; w.days++;
        w.net += r.net; w.card += r.card; w.cash += r.cash; w.account += r.account;
        w.profit += r.profit; w.costedNet += r.costedNet;
        weeks.set(wk, w);
      }
      for (const [wk, w] of [...weeks].sort()) {
        const pp = payParts(w);
        trend.push({ key: wk, label: shortDate(wk), value: w.amount, parts: pp, line2: profitOn ? w.profit : undefined, title: `Week of ${longDate(wk)}`,
          rows: [['Sales', money(w.amount)], ...payRows(pp, w.amount), ...(profitOn ? profitRows(w) : []), ['Orders', int(w.orders)], ['Trading days', w.days]] });
      }
    }

    const products = productRows(model, invs, prevInvs, basis).filter((p) => !p.unallocated);
    const movers = products.filter((p) => p.prevAmount > 0 || p.amount > 0);
    const rising = [...movers].filter((p) => p.delta > 0).sort((a, b) => b.delta - a.delta).slice(0, 8);
    const falling = [...movers].filter((p) => p.delta < 0).sort((a, b) => a.delta - b.delta).slice(0, 8);
    const top = products.filter((p) => p.amount > 0).slice(0, 10);

    // pareto
    let acc = 0, pareto = 0;
    const sold = products.filter((p) => p.amount > 0);
    const tot = sold.reduce((s, p) => s + p.amount, 0);
    for (const p of sold) { acc += p.amount; pareto++; if (acc >= tot * 0.8) break; }
    const dormant = products.filter((p) => p.amount === 0 && p.prevAmount > 0).sort((a, b) => b.prevAmount - a.prevAmount);

    const hours = hourlyRows(invs, basis);
    const wd = weekdayRows(invs, basis);
    const heat = heatmap(invs, basis);
    const dayRows = dailyRows(invs, basis);
    const months = monthlyRows(model.invoices.filter((i) => ch === 'all' || i.channel === ch), basis).slice(-13);

    // is the latest day complete? compare its last order with the usual closing time
    const bizMin = (i) => ((i.minute - DAY_START_HOUR * 60 + 1440) % 1440);
    const lastByDay = new Map();
    for (const i of model.invoices) {
      if (i.date >= addDays(L, -28)) lastByDay.set(i.date, Math.max(lastByDay.get(i.date) ?? 0, bizMin(i)));
    }
    const closes = [...lastByDay].filter(([k]) => k !== L).map(([, v]) => v).sort((a, b) => a - b);
    const usualClose = closes.length ? closes[Math.floor(closes.length / 2)] : null;
    const lastOrder = lastByDay.get(L);
    const partial = usualClose != null && lastOrder != null && lastOrder < usualClose - 60;
    const toClock = (m) => timeLabel((m + DAY_START_HOUR * 60) % 1440);

    // profit (only when a cost sheet is loaded)
    let profit = null;
    if (model.hasCosts) {
      const rank = profitRanking(model, invs, prevInvs);
      const me = menuEngineering(rank.rows);
      profit = { rank, me, cur: summarize(invs, 'profit'), prev: summarize(prevInvs, 'profit') };
    }

    return { profit, partial, lastOrderClock: lastOrder != null ? toClock(lastOrder) : null, usualCloseClock: usualClose != null ? toClock(usualClose) : null, last7, prev7, lastDay, lastWeekSameDay, proj, lastMonth, cur, prev, trend, rising, falling, top, pareto, soldCount: sold.length, dormant, hours, wd, heat, dayRows, months };
  }, [model, invs, prevInvs, basis, ch, L, filters.from, filters.to, ctx.len, ctx.live?.profitLine, ctx.live?.showMA, ctx.live?.showDow]);

  const activeHours = d.hours.filter((h) => h.orders > 0).map((h) => h.key).sort((a, b) => hourOrder(a) - hourOrder(b));
  const hoursRange = activeHours.length
    ? Array.from({ length: hourOrder(activeHours[activeHours.length - 1]) - hourOrder(activeHours[0]) + 1 }, (_, i) => (activeHours[0] + i) % 24)
    : [];
  const dowOrder = [1, 2, 3, 4, 5, 6, 0];
  const insights = buildInsights(d, ctx);
  const basisWord = basisWordOf(basis);

  return (
    <div className="stack">
      <section aria-label="Key indicators">
        <p className="faint" style={{ margin: '0 0 8px', fontSize: 12.5 }}>
          Headline figures up to the latest day in the data ({longDate(L)}), {basisWord} amounts.
          {d.partial && <> <span className="pill warn">⚠ {shortDate(L)} looks incomplete</span> last order at {d.lastOrderClock}, the shop usually closes around {d.usualCloseClock}. The backup was probably taken during the day.</>}
        </p>
        <div className="kpis">
          <Kpi label="Last 7 days" value={money(d.last7.amount)} delta={change(d.last7.amount, d.prev7.amount)} sub="vs previous 7 days" />
          <Kpi label="Orders · last 7 days" value={int(d.last7.orders)} delta={change(d.last7.orders, d.prev7.orders)} sub={`${dec1(d.last7.orders / 7)} per day`} />
          <Kpi label="Avg ticket · last 7 days" value={money2(d.last7.avgTicket)} delta={change(d.last7.avgTicket, d.prev7.avgTicket)} sub={`${dec1(d.last7.itemsPerOrder)} items / order`} />
          <Kpi label={`Latest day · ${DOW[new Date(L + 'T00:00:00Z').getUTCDay()]} ${shortDate(L)}`} value={money(d.lastDay.amount)} delta={change(d.lastDay.amount, d.lastWeekSameDay.amount)} sub={d.partial ? `vs same day last week · partial day (to ${d.lastOrderClock})` : 'vs same day last week'} />
          <Kpi label={`Month to date · ${monthLabel(d.proj.month)}`} value={money(d.proj.mtd)}
            sub={d.proj.finished ? <>Month complete · last month {compact(d.lastMonth.amount)} <Delta v={change(d.proj.mtd, d.lastMonth.amount)} /></> : <>
              Run rate <b>{compact(d.proj.runRate)}</b> <span className="faint">({d.proj.elapsed} of {d.proj.days} days)</span>
              {' '}· last month {compact(d.lastMonth.amount)} <Delta v={change(d.proj.runRate, d.lastMonth.amount)} /></>} />
          {d.profit && (
            <Kpi label="Gross profit · selected period" value={money(d.profit.cur.profit)} delta={change(d.profit.cur.profit, d.profit.prev.profit)}
              sub={`margin ${marginFmt(d.profit.cur.margin)} · cost known for ${pct(d.profit.cur.coverage, 0)} of sales`} />
          )}
          <Kpi label="Discounts · selected period" value={pct(d.cur.discPct)} delta={d.prev.discPct ? d.cur.discPct - d.prev.discPct : null} invert
            sub={`${money(d.cur.disc)} given`} />
        </div>
      </section>

      <div className="card">
        <div className="card-head">
          <div>
            <h2>{ctx.len > 190 ? 'Weekly' : 'Daily'} sales · {longDate(filters.from)} – {longDate(filters.to)}</h2>
            <p>
              {money(d.cur.amount)} from {int(d.cur.orders)} orders · avg ticket {money2(d.cur.avgTicket)} · vs previous period ({shortDate(prevFrom)} – {shortDate(prevTo)}):{' '}
              <Delta v={change(d.cur.amount, d.prev.amount)} />
            </p>
          </div>
          <ChartLineToggles ctx={ctx} weekly={ctx.len > 190} />
        </div>
        <BarLineChart data={d.trend} height={260} series={PAY_SERIES} lines={chartLines(chartLineFlags(ctx, ctx.len > 190))} />
      </div>

      <div className="grid two">
        <MoverCard title="Top increasing products" periods={{ from: filters.from, to: filters.to, prevFrom, prevTo }} basisWord={basisWord} items={d.rising} up openProduct={openProduct} />
        <MoverCard title="Top declining products" periods={{ from: filters.from, to: filters.to, prevFrom, prevTo }} basisWord={basisWord} items={d.falling} openProduct={openProduct} />
      </div>

      <div className="grid three">
        <div className="card">
          <div className="card-head"><div><h2>Insights for this period</h2><p>Generated from the selected dates and channel.</p></div></div>
          <ul className="insights">
            {insights.map((x, i) => (
              <li key={i}><span className="ic" aria-hidden="true">{x.icon}</span><span>{x.text}</span></li>
            ))}
          </ul>
        </div>
        <div className="card">
          <div className="card-head"><div><h2>Best-selling products</h2><p>Share of {basisWord} sales in the period</p></div></div>
          <ul className="barlist">
            {d.top.map((p) => (
              <li key={p.key}>
                <button className="name" onClick={() => openProduct(p.key)} title={p.name}>{p.rank}. {p.name}</button>
                <span className="val">{money(p.amount)} <span className="faint">{pct(p.share, 0)}</span></span>
                <div className="track"><div className="fill" style={{ width: (p.amount / d.top[0].amount) * 100 + '%' }} /></div>
              </li>
            ))}
          </ul>
        </div>
      </div>

      {d.profit && (
        <div className="grid two">
          <div className="card">
            <div className="card-head">
              <div>
                <h2>Most profitable products · share of daily profit</h2>
                <p>Gross profit in the period ({money(d.profit.rank.total / d.profit.rank.days)} per trading day). Full list in “Profit & costs”.</p>
              </div>
            </div>
            <ul className="barlist">
              {d.profit.rank.rows.slice(0, 10).map((p, i) => (
                <li key={p.key}>
                  <button className="name" onClick={() => openProduct(p.key)} title={p.name}>{i + 1}. {p.name}</button>
                  <span className="val">{pct(p.profitShare)} <span className="faint">· {money(p.profitPerDay)}/day · {marginFmt(p.margin)} margin</span></span>
                  <div className="track"><div className="fill" style={{ width: (p.profitShare / d.profit.rank.rows[0].profitShare) * 100 + '%', background: 'var(--good)' }} /></div>
                </li>
              ))}
            </ul>
          </div>
          <div className="card">
            <div className="card-head"><div><h2>Menu engineering</h2><p>Popularity vs profit per item for products with a known cost.</p></div></div>
            <div className="menu-grid" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
              {MENU_CLASSES.map(([cls, what]) => {
                const items = d.profit.me.items.filter((r) => r.menuClass === cls).sort((a, b) => b.profit - a.profit);
                return (
                  <div key={cls} className={'menu-cell mc-' + cls.toLowerCase()}>
                    <div className="menu-cell-head"><b>{cls}s · {items.length}</b></div>
                    <div className="faint" style={{ fontSize: 12 }}>{what}</div>
                    <ul>{items.slice(0, 3).map((r) => <li key={r.key}><button className="linklike" onClick={() => openProduct(r.key)}>{r.name}</button></li>)}</ul>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      <div className="card">
        <div className="card-head">
          <div>
            <h2>When are you busy? Average sales by weekday and hour</h2>
            <p>{basisWord[0].toUpperCase() + basisWord.slice(1)} sales on a typical day for each weekday and hour in the period (the middle value, so one big order does not make an hour look busy; switch to Average to compare). Hours after midnight count toward the previous business day.</p>
          </div>
        </div>
        <Heatmap cells={d.heat} dows={dowOrder} dowLabels={dowOrder.map((x) => DOW[x])} hours={hoursRange} fmt={money} subFmt={dec1} />
      </div>

      <div className="grid two">
        <div className="card">
          <div className="card-head"><div><h2>Average sales by weekday</h2><p>Average {basisWord} sales per trading day</p></div></div>
          <BarLineChart height={200}
            data={d.wd.map((w) => ({ key: w.key, label: w.label, value: w.avgPerDay, title: `${w.label} (${w.days} days)`,
              rows: [['Avg sales', money(w.avgPerDay)], ['Avg orders', dec1(w.avgOrders)]] }))} />
        </div>
        <div className="card">
          <div className="card-head"><div><h2>Sales by hour</h2><p>Average {basisWord} sales per day in each hour</p></div></div>
          <BarLineChart height={200}
            data={d.hours.map((h) => ({ key: h.key, label: String(h.key).padStart(2, '0'), value: h.avgPerDay, title: hourRange(h.key),
              rows: [['Avg sales/day', money(h.avgPerDay)], ['Orders/day', dec1(h.ordersPerDay)], ['Share', pct(h.share)]] }))} />
        </div>
      </div>

      <div className="grid two">
        <div className="card">
          <div className="card-head"><div><h2>Monthly trend</h2><p>Last 13 months, {basisWord} sales. A light bar shows the run rate of an unfinished month.</p></div></div>
          <BarLineChart height={220}
            barLabel="Sales" ghostLabel={d.months.some((m) => runRateFor(m.key, m.amount, L)) ? 'Run rate (unfinished month)' : null}
            data={d.months.map((m, mi) => {
              const rr = runRateFor(m.key, m.amount, L);
              const prevM = d.months[mi - 1];
              const mom = rr ? (prevM?.amount ? rr.value / prevM.amount - 1 : null) : m.change;
              return { key: m.key, label: monthLabel(m.key).slice(0, 3) + ' ' + m.key.slice(2, 4), value: m.amount, ghost: rr?.value, title: monthLabel(m.key) + (rr ? ` (${rr.elapsed} of ${rr.days} days)` : ''),
                rows: [['Sales', money(m.amount)], ...(rr ? [['Run rate', money(rr.value)]] : []), ['Orders', int(m.orders)], ['Avg per day', money(m.avgPerDay)], [rr ? 'Run rate vs prev month' : 'vs prev month', signedPct(mom)]] };
            })} />
        </div>
        <div className="card">
          <div className="card-head"><div><h2>How customers pay</h2><p>Selected period, share of net sales</p></div></div>
          <PaymentMix s={d.cur} />
        </div>
      </div>
    </div>
  );
}

function MoverCard({ title, periods, basisWord, items, up, openProduct }) {
  const max = Math.max(1, ...items.map((p) => Math.abs(p.delta)));
  return (
    <div className="card">
      <div className="card-head">
        <div>
          <h2>{up ? '▲' : '▼'} {title}</h2>
          <p>Change in {basisWord} sales between two periods of equal length:</p>
          <div className="periods">
            <span><span className="faint">Before</span> <b>{longDate(periods.prevFrom)} – {longDate(periods.prevTo)}</b></span>
            <span aria-hidden="true">→</span>
            <span><span className="faint">Now</span> <b>{longDate(periods.from)} – {longDate(periods.to)}</b></span>
          </div>
        </div>
      </div>
      {!items.length && <p className="muted">No products {up ? 'increased' : 'declined'} in this period.</p>}
      <ul className="barlist">
        {items.map((p) => (
          <li key={p.key}>
            <button className="name" onClick={() => openProduct(p.key)} title={p.name}>{p.name}</button>
            <span className="val">
              <span className={up ? 'up' : 'down'}>{signedMoney(p.delta)}</span>{' '}
              <span className="faint">{p.change == null ? 'new' : signedPct(p.change)}</span>
            </span>
            <div className="track"><div className="fill" style={{ width: (Math.abs(p.delta) / max) * 100 + '%', background: up ? 'var(--good)' : 'var(--bad)' }} /></div>
            <span className="faint" style={{ gridColumn: '1 / -1', fontSize: 11.5 }}>
              Before {money(p.prevAmount)} → now {money(p.amount)} · qty {int(p.prevQty)} → {int(p.qty)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function PaymentMix({ s }) {
  const total = s.net || 1;
  const rows = [
    ['Card', s.card], ['Cash', s.cash], ['On account', s.account],
  ];
  return (
    <ul className="barlist">
      {rows.map(([k, v]) => (
        <li key={k}>
          <span className="name">{k}</span>
          <span className="val">{money(v)} <span className="faint">{pct(v / total)}</span></span>
          <div className="track"><div className="fill" style={{ width: Math.max(0, (v / total) * 100) + '%' }} /></div>
        </li>
      ))}
      <li><span className="faint" style={{ gridColumn: '1 / -1', fontSize: 12 }}>
        Gross {money(s.gross)} − discounts {money(s.disc)} = net {money(s.net)}{s.returns ? ` · ${s.returns} returns included` : ''}
      </span></li>
    </ul>
  );
}

function buildInsights(d, ctx) {
  const out = [];
  const days = d.dayRows.filter((r) => r.orders > 0);
  if (days.length) {
    const best = days.reduce((a, b) => (b.amount > a.amount ? b : a));
    const worst = days.reduce((a, b) => (b.amount < a.amount ? b : a));
    out.push({ icon: '🏆', text: <>Best day: <b>{DOW[best.dow]} {longDate(best.key)}</b> with {money(best.amount)} ({int(best.orders)} orders). Weakest: {DOW[worst.dow]} {longDate(worst.key)} with {money(worst.amount)}.</> });
  }
  const hrs = d.hours.filter((h) => h.orders > 0);
  if (hrs.length) {
    const peak = hrs.reduce((a, b) => (b.amount > a.amount ? b : a));
    const top3 = [...hrs].sort((a, b) => b.amount - a.amount).slice(0, 3);
    const share3 = top3.reduce((s, h) => s + h.share, 0);
    out.push({ icon: '⏰', text: <>Peak hour is <b>{hourRange(peak.key)}</b> ({pct(peak.share)} of sales). The 3 busiest hours ({top3.map((h) => String(h.key).padStart(2, '0')).join(', ')}h) bring {pct(share3)}. Plan staff around them.</> });
    const quiet = hrs.filter((h) => h.ordersPerDay < 1 && hourOrder(h.key) > hourOrder(DAY_START_HOUR));
    if (quiet.length) out.push({ icon: '💤', text: <>Quiet hours with less than 1 order per day: {quiet.map((h) => hourRange(h.key)).join(', ')}. Consider shorter hours or a promotion.</> });
  }
  const wd = d.wd.filter((w) => w.days > 0);
  if (wd.length > 1) {
    const b = wd.reduce((a, c) => (c.avgPerDay > a.avgPerDay ? c : a));
    const w = wd.reduce((a, c) => (c.avgPerDay < a.avgPerDay ? c : a));
    out.push({ icon: '📅', text: <><b>{b.label}</b> is the strongest weekday (avg {money(b.avgPerDay)}), <b>{w.label}</b> the weakest (avg {money(w.avgPerDay)}, {pct(1 - w.avgPerDay / b.avgPerDay, 0)} lower).</> });
  }
  if (d.prev.orders) {
    const tc = (d.cur.avgTicket - d.prev.avgTicket) / (d.prev.avgTicket || 1);
    const oc = (d.cur.orders - d.prev.orders) / d.prev.orders;
    out.push({ icon: '🧾', text: <>Compared with the previous period, orders changed <b className={oc >= 0 ? 'up' : 'down'}>{signedPct(oc)}</b> and the average ticket <b className={tc >= 0 ? 'up' : 'down'}>{signedPct(tc)}</b>. {Math.abs(oc) > Math.abs(tc) ? 'Customer traffic is driving the change.' : 'Spend per order is driving the change.'}</> });
  }
  if (d.soldCount) {
    out.push({ icon: '🎯', text: <><b>{d.pareto}</b> of {d.soldCount} products ({pct(d.pareto / d.soldCount, 0)}) make 80% of sales. Keep them always in stock and consider trimming the long tail.</> });
  }
  if (d.cur.gross) {
    const diff = d.prev.gross ? d.cur.discPct - d.prev.discPct : null;
    out.push({ icon: '🏷️', text: <>Discounts were {pct(d.cur.discPct)} of gross sales ({money(d.cur.disc)}){diff != null ? <>, {diff >= 0 ? 'up' : 'down'} {Math.abs(diff * 100).toFixed(1)} pts vs the previous period</> : ''}.</> });
  }
  if (d.dormant.length) {
    out.push({ icon: '⚠️', text: <>{d.dormant.length} product{d.dormant.length > 1 ? 's' : ''} sold in the previous period but not at all in this one, e.g. {d.dormant.slice(0, 3).map((p) => `${p.name} (${money(p.prevAmount)} before)`).join(', ')}.</> });
  }
  if (!d.proj.finished) {
    out.push({ icon: '📈', text: <>{monthLabel(d.proj.month)} run rate: <b>{money(d.proj.runRate)}</b> ({money(d.proj.mtd)} in {d.proj.elapsed} days ÷ {d.proj.elapsed} × {d.proj.days}) vs {money(d.lastMonth.amount)} last month. A weekday-aware projection (remaining days at their weekday average of the last 4 weeks) gives {money(d.proj.projected)}.</> });
  }
  if (d.profit) {
    const { rank, me, cur } = d.profit;
    out.push({ icon: '💰', text: <>Gross profit was <b>{money(cur.profit)}</b> ({money(rank.total / rank.days)} per day) at a <b>{marginFmt(cur.margin)}</b> margin. {cur.coverage < 0.9 ? <>Only {pct(cur.coverage, 0)} of sales have a known cost; add the rest in “Profit & costs” for a complete figure.</> : ''}</> });
    const topProfit = rank.rows[0];
    const topSeller = d.top.find((p) => !p.unallocated);
    if (topProfit && topSeller) {
      out.push({ icon: '🥇', text: topProfit.key === topSeller.key
        ? <><b>{topProfit.name}</b> is both the best seller and the biggest profit earner ({pct(topProfit.profitShare)} of profit).</>
        : <><b>{topProfit.name}</b> earns the most profit ({pct(topProfit.profitShare)} of profit), while <b>{topSeller.name}</b> sells the most.</> });
    }
    const wh = me.items.filter((r) => r.menuClass === 'Workhorse').sort((a, b) => b.qty - a.qty)[0];
    if (wh) out.push({ icon: '🐴', text: <><b>{wh.name}</b> is popular ({int(wh.qty)} sold) but earns only {money2(wh.unitProfit)} per item vs the {money2(me.profitLine)} average. A small price rise or cheaper recipe would add up fast.</> });
    const pz = me.items.filter((r) => r.menuClass === 'Puzzle').sort((a, b) => b.profit - a.profit)[0];
    if (pz) out.push({ icon: '🧩', text: <><b>{pz.name}</b> makes {money2(pz.unitProfit)} per item but sells little ({int(pz.qty)}). Worth promoting.</> });
    if (cur.profit > 0 && d.cur.disc > 0) out.push({ icon: '🏷️', text: <>Discounts cost {money(d.cur.disc)}, equal to <b>{pct(d.cur.disc / cur.profit, 0)}</b> of gross profit.</> });
    const neg = rank.rows.filter((r) => r.margin != null && r.margin < 0);
    if (neg.length) out.push({ icon: '⛔', text: <>{neg.length} item{neg.length > 1 ? 's sell' : ' sells'} below cost: {neg.slice(0, 3).map((r) => `${r.name} (${marginFmt(r.margin)})`).join(', ')}. Check the price or the linked cost.</> });
  }
  if (ctx.filters.channel === 'all' && d.cur.net) {
    out.push({ icon: '💳', text: <>{pct(d.cur.card / d.cur.net, 0)} of sales were paid by card, {pct(d.cur.cash / d.cur.net, 0)} in cash and {pct(d.cur.account / d.cur.net, 0)} on account.</> });
  }
  return out;
}
