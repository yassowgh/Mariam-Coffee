import { useEffect } from 'react';

// Search and filters for every table on the page, without changing each page: a small bar is placed above each
// table (".table-wrap") with a search box and a drop-down per column that has a few repeated values (category,
// status, account…). Rows that do not match are hidden with an attribute React does not manage, and the bar
// follows the table as its rows change. Tables smaller than 4 rows, and tables with their own search
// (data-no-tools on a parent), get no bar.
const MIN_ROWS = 4, MAX_OPTIONS = 30;
const NUMERIC = /^[\s\d.,%₺$€+−–\-/:()#×]*(TL|h|x)?[\s\d.,%₺$€+−–\-/:()#]*$/i;
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

function bodyRows(table) { return [...table.querySelectorAll(':scope > tbody > tr')]; }
function dataRows(table) {
  // group headings and opened details (one cell across the whole table) are not data rows
  return bodyRows(table).filter((tr) => !(tr.cells.length === 1 && tr.cells[0].colSpan > 1));
}

function columnsOf(table) {
  const heads = [...table.querySelectorAll(':scope > thead > tr:last-child > th')].map((th) => clean(th.textContent));
  const rows = dataRows(table);
  const cols = [];
  heads.forEach((label, i) => {
    if (!label) return;
    const vals = rows.map((tr) => clean(tr.cells[i]?.textContent).slice(0, 60)).filter((v) => v && v !== '–');
    if (vals.length < 2) return;
    const distinct = [...new Set(vals)];
    const numeric = vals.filter((v) => NUMERIC.test(v)).length / vals.length > 0.6;
    if (numeric || distinct.length < 2 || distinct.length > MAX_OPTIONS || distinct.length > rows.length * 0.8) return;
    cols.push({ i, label, options: distinct.sort((a, b) => a.localeCompare(b)) });
  });
  return cols;
}

function apply(bar) {
  const table = bar.__wrap?.querySelector('table');
  if (!table) return;
  const q = clean(bar.querySelector('input')?.value).toLowerCase();
  const sel = [...bar.querySelectorAll('select')].map((s) => ({ i: Number(s.dataset.col), v: s.value })).filter((s) => s.v);
  let shown = 0, total = 0;
  const rows = bodyRows(table);
  const isWhole = (tr) => tr.cells.length === 1 && tr.cells[0].colSpan > 1;
  const vis = rows.map((tr) => {
    if (isWhole(tr)) return null; // decided below
    total++;
    const ok = (!q || clean(tr.textContent).toLowerCase().includes(q)) && sel.every((s) => clean(tr.cells[s.i]?.textContent).slice(0, 60) === s.v);
    if (ok) shown++;
    return ok;
  });
  rows.forEach((tr, i) => {
    if (vis[i] === null) {
      // a row across the whole table: an opened detail (an editor, a form) follows the row above it;
      // a group heading shows when one of the rows under it shows
      const heading = !tr.querySelector('input, select, textarea, button, table, form') && rows[i + 1] && !isWhole(rows[i + 1]);
      if (!heading && i > 0) vis[i] = !!vis[i - 1];
      else { let any = false; for (let j = i + 1; j < rows.length && vis[j] !== null && !isWhole(rows[j]); j++) if (vis[j]) { any = true; break; } vis[i] = any || !(q || sel.length); }
    }
    if (vis[i]) tr.removeAttribute('data-tt-hide'); else tr.setAttribute('data-tt-hide', '');
  });
  const count = bar.querySelector('.tt-count');
  if (count) count.textContent = q || sel.length ? `${shown} of ${total} rows` : '';
  const reset = bar.querySelector('.tt-reset');
  if (reset) reset.hidden = !(q || sel.length);
}

function refreshOptions(bar) {
  const table = bar.__wrap?.querySelector('table');
  if (!table) return;
  const cols = columnsOf(table);
  const key = cols.map((c) => c.i + ':' + c.options.join('|')).join('§');
  if (bar.__key === key) return;
  bar.__key = key;
  const old = Object.fromEntries([...bar.querySelectorAll('select')].map((s) => [s.dataset.col, s.value]));
  bar.querySelectorAll('select').forEach((s) => s.remove());
  const anchor = bar.querySelector('.tt-count');
  for (const c of cols) {
    const s = document.createElement('select');
    s.className = 'cell-input tt-select';
    s.dataset.col = String(c.i);
    s.setAttribute('aria-label', `Filter by ${c.label}`);
    s.append(new Option(`${c.label}: all`, ''));
    for (const o of c.options) s.append(new Option(o, o));
    if (old[c.i] && c.options.includes(old[c.i])) s.value = old[c.i];
    s.addEventListener('change', () => apply(bar));
    bar.insertBefore(s, anchor);
  }
}

function makeBar(wrap) {
  const bar = document.createElement('div');
  bar.className = 'tt-bar no-print';
  bar.__wrap = wrap;
  const input = document.createElement('input');
  input.type = 'search'; input.className = 'cell-input tt-search'; input.placeholder = 'Search this table…'; input.setAttribute('aria-label', 'Search this table');
  input.addEventListener('input', () => apply(bar));
  const count = document.createElement('span'); count.className = 'tt-count muted';
  const reset = document.createElement('button'); reset.type = 'button'; reset.className = 'btn small ghost tt-reset'; reset.textContent = 'Clear'; reset.hidden = true;
  reset.addEventListener('click', () => { input.value = ''; bar.querySelectorAll('select').forEach((s) => { s.value = ''; }); apply(bar); });
  bar.append(input, count, reset);
  wrap.parentNode.insertBefore(bar, wrap);
  wrap.__bar = bar;
  return bar;
}

function scan(root) {
  // bars whose table is gone
  for (const bar of root.querySelectorAll('.tt-bar')) if (!bar.__wrap?.isConnected || bar.nextElementSibling !== bar.__wrap) { if (bar.__wrap) bar.__wrap.__bar = null; bar.remove(); }
  for (const wrap of root.querySelectorAll('.table-wrap')) {
    const table = wrap.querySelector('table');
    if (!table || wrap.closest('[data-no-tools]')) continue;
    if (!wrap.__bar && dataRows(table).length < MIN_ROWS) continue;
    const bar = wrap.__bar && wrap.__bar.isConnected ? wrap.__bar : makeBar(wrap);
    refreshOptions(bar);
    apply(bar);
  }
}

/** Mount once: adds the bars to every table inside <main> and keeps them up to date. */
export default function TableTools() {
  useEffect(() => {
    let timer = null;
    const run = () => { timer = null; const root = document.querySelector('main'); if (root) scan(root); };
    const later = () => { if (!timer) timer = setTimeout(run, 150); };
    const obs = new MutationObserver((list) => {
      // our own changes (inside a bar) do not count
      if (list.every((m) => m.target.closest?.('.tt-bar') || (m.target.parentElement && m.target.parentElement.closest?.('.tt-bar')))) return;
      later();
    });
    obs.observe(document.body, { childList: true, subtree: true, characterData: true });
    run();
    return () => { obs.disconnect(); if (timer) clearTimeout(timer); };
  }, []);
  return null;
}
