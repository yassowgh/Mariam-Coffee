import { useEffect, useState } from 'react';
import App from './App.jsx';
import Header from './components/Header.jsx';
import { api, hasRole, isViewOnly, ROLE_LABELS, setViewOnly } from './lib/api.js';
import { applyLang, chosenHere, getLang, setLangSaver } from './lib/i18n.js';
import Login, { SetPassword } from './staff/Login.jsx';
import Accounting from './staff/Accounting.jsx';
import Finance from './staff/Finance.jsx';
import Inventory from './staff/Inventory.jsx';
import Customers from './staff/Customers.jsx';
import Purchases from './staff/Purchases.jsx';
import TillChecks from './staff/TillChecks.jsx';
import Issues from './staff/Issues.jsx';
import Salaries from './staff/Salaries.jsx';
import Schedule from './staff/Schedule.jsx';
import Clock from './staff/Clock.jsx';
import Attendance from './staff/Attendance.jsx';
import Team from './staff/Team.jsx';
import Settings from './staff/Settings.jsx';
import WebsiteEditor from './staff/WebsiteEditor.jsx';
import Account from './staff/Account.jsx';
import TableTools from './components/TableTools.jsx';
import Suppliers from './staff/Suppliers.jsx';
import ToPay from './staff/ToPay.jsx';
import ProductCosts from './staff/ProductCosts.jsx';
import MyPay from './staff/MyPay.jsx';

// [key, label, roles allowed (owner always)]
const AREAS = [
  ['reports', 'Sales reports', ['manager', 'accountant', 'viewer']],
  ['clock', 'Clock in / out', ['barista']],
  ['mypay', 'My hours & pay', ['barista', 'manager', 'accountant', 'viewer']],
  ['customers', 'Customers', ['barista', 'manager', 'accountant', 'viewer']],
  ['accounting', 'Accounting', ['accountant', 'viewer']],
  ['finance', 'Finance', ['accountant', 'viewer']],
  ['inventory', 'Inventory', ['manager', 'accountant', 'viewer']],
  ['purchases', 'Purchases', ['barista', 'manager', 'accountant', 'viewer']],
  ['tillchecks', 'Till checks', ['manager', 'accountant', 'viewer']],
  ['issues', 'To fix', ['manager', 'accountant', 'viewer']],
  ['topay', 'To pay', ['accountant', 'viewer']],
  ['suppliers', 'Suppliers', ['manager', 'accountant', 'viewer']],
  ['productcosts', 'Product costs', ['manager', 'accountant', 'viewer']],
  ['schedule', 'Schedule', ['manager', 'viewer']],
  ['attendance', 'Timesheets', ['manager', 'viewer']],
  ['team', 'Team', ['manager', 'accountant', 'viewer']],
  ['salaries', 'Salaries', ['manager', 'accountant', 'viewer']],
  ['teampay', 'Team salaries', ['manager', 'accountant', 'viewer']],
  ['website', 'Website', []],
  ['settings', 'Settings', []],
];
// The menu in 5 groups, each with plain sub-tabs: [group, label, [area, sub-tab label]...]. "Classic menu" (account menu)
// shows the old flat list instead; the choice is kept on this device.
const GROUPS = [
  ['sales', 'Sales', [['reports', 'Sales reports'], ['customers', 'Customers'], ['tillchecks', 'Deleted orders (till)']]],
  ['money', 'Money', [['topay', 'To pay'], ['accounting', 'Costs & invoices'], ['suppliers', 'Suppliers'], ['salaries', 'Salaries'], ['finance', 'Reports & P&L'], ['issues', 'To fix']]],
  ['stock', 'Stock', [['inventory', 'Stock'], ['purchases', 'Purchase requests'], ['productcosts', 'Product costs']]],
  ['team', 'Team', [['clock', 'Clock in / out'], ['mypay', 'My hours & pay'], ['schedule', 'Schedule'], ['attendance', 'Timesheets'], ['team', 'People'], ['teampay', 'Team salaries']]],
  ['settings', 'Settings', [['settings', 'Settings'], ['website', 'Website']]],
];
const groupOf = (k) => GROUPS.find(([, , tabs]) => tabs.some(([a]) => a === k));
// owner: everything; accountant: sales, accounting, salaries; manager: schedule, timesheets, team, salaries; barista: clock
// a manager who is not an accountant sees hours, not salaries
const allowed = (user) => AREAS.filter(([, , roles]) => hasRole(user, ...roles))
  .map(([k, label, roles]) => [k, (k === 'salaries' || k === 'teampay') && !hasRole(user, 'accountant', 'viewer') ? 'Team hours' : label, roles]);

/** Signs people in and shows only the parts of the site their role allows. */
export default function Root() {
  const [state, setState] = useState({ status: 'checking' });
  // link from an invitation or password email: /staff?set=TOKEN or ?reset=TOKEN
  const [linkToken, setLinkToken] = useState(() => { const q = new URLSearchParams(location.search); return q.get('set') || q.get('reset'); });
  const [area, setArea] = useState(null);
  const [showAccount, setShowAccount] = useState(false);
  const [wantLogin, setWantLogin] = useState(false);
  const [classic, setClassic] = useState(() => { try { return localStorage.getItem('mc-menu') === 'classic'; } catch { return false; } });
  const setMenu = (c) => { setClassic(c); try { localStorage.setItem('mc-menu', c ? 'classic' : 'groups'); } catch { /* storage unavailable */ } };

  async function check() {
    try {
      const me = await api('me');
      if (me.user) signedIn(me.user);
      else setState({ status: 'login', firstRun: me.firstRun });
    } catch (e) {
      // no server (local preview): show the reports on their own, as before
      setState(e.status === 0 || e.status === 404 || e.status === 503 || /published website/.test(e.message) ? { status: 'offline' } : { status: 'login', error: e.message });
    }
  }
  function signedIn(user) {
    // the language saved on the account wins; the switch saves new choices to the account
    const save = (lang) => api('me/lang', { method: 'POST', body: { lang } }).catch(() => {});
    if (chosenHere()) { if (getLang() !== user.lang) save(getLang()); } // chosen on this device: keep it, remember it on the account
    else if (user.lang && user.lang !== getLang()) applyLang(user.lang, false);
    setLangSaver(save);
    setState({ status: 'ready', user });
    setViewOnly(isViewOnly(user));
    setWantLogin(false);
    const list = allowed(user).map(([k]) => k);
    let saved = null;
    try { saved = localStorage.getItem('mc-area'); } catch { /* storage unavailable */ }
    // owner starts on the reports; staff start on their own page
    setArea(list.includes(saved) ? saved : list.find((k) => k !== 'reports' || user.roles.includes('owner')) || list[0]);
  }
  useEffect(() => {
    check();
    const out = () => setState((s) => (s.status === 'ready' ? { status: 'login', error: 'You were signed out. Please sign in again.' } : s));
    window.addEventListener('mc-signed-out', out);
    return () => window.removeEventListener('mc-signed-out', out);
  }, []);

  function go(k) {
    setArea(k);
    window.scrollTo(0, 0);
    try { localStorage.setItem('mc-area', k); } catch { /* storage unavailable */ }
  }
  async function logout() {
    try { await api('logout', { method: 'POST' }); } catch { /* ignore */ }
    setLangSaver(null);
    setState({ status: 'login' });
    setShowAccount(false);
  }

  if (state.status === 'offline') return <App />;
  if (state.status === 'checking') {
    return (<><Header title="Mariam Coffee" subtitle=" " /><main><div className="card progress-card"><p className="muted" style={{ margin: 0 }}>Loading…</p></div></main></>);
  }
  // /staff = the staff link: straight to sign-in, never the sales
  const staffLink = location.pathname.replace(/\/+$/, '') === import.meta.env.BASE_URL + 'staff';
  if (linkToken) {
    return (<><Header title="Mariam Coffee" subtitle="Staff" /><main><SetPassword token={linkToken} onDone={() => {
      setLinkToken(null);
      try { history.replaceState(null, '', import.meta.env.BASE_URL + 'staff'); } catch { /* ignore */ }
      setState({ status: 'login' });
    }} /></main></>);
  }
  if (state.status === 'login') {
    if (staffLink) {
      return (<><Header title="Mariam Coffee" subtitle="Staff sign-in" /><main><Login firstRun={state.firstRun} error={state.error} onDone={signedIn} /></main></>);
    }
    // the sales reports are open to everyone with the main link; staff sign in for their own pages
    if (!wantLogin && !state.error) {
      const signInBtn = <button className="btn small" onClick={() => setWantLogin(true)} title="Staff and owner sign-in">👤 Staff sign-in</button>;
      return <App shell={{ user: null, areas: null, account: signInBtn }} />;
    }
    return (<><Header title="Mariam Coffee" subtitle="Staff and owner sign-in"
      account={<button className="btn small" onClick={() => { setWantLogin(false); setState({ status: 'login', firstRun: state.firstRun }); }}>← Sales reports</button>} />
      <main><Login firstRun={state.firstRun} error={state.error} onDone={signedIn} /></main></>);
  }

  const { user } = state;
  if (user.mustChange) {
    return (
      <>
        <Header title="Mariam Coffee" subtitle={`Signed in as ${user.name}`} account={<button className="btn small" onClick={logout}>Sign out</button>} />
        <main>
          <div className="card login">
            <h2>Welcome, {user.name.split(' ')[0]}</h2>
            <p className="muted" style={{ margin: 0 }}>Before you start, please choose your own password. Only you will know it.</p>
            <Account forced onDone={() => signedIn({ ...user, mustChange: false })} />
          </div>
        </main>
      </>
    );
  }
  const list = allowed(user);
  const can = new Set(list.map(([k]) => k));
  // the groups this person may open, each with only the sub-tabs they may open
  const groups = GROUPS.map(([g, label, tabs]) => [g, label, tabs.filter(([a]) => can.has(a)).map(([a, l]) => [a, (a === 'salaries' || a === 'teampay') && !hasRole(user, 'accountant', 'viewer') ? 'Team hours' : l])]).filter(([, , t]) => t.length);
  const cur = groupOf(area)?.[0];
  const subTabs = groups.find(([g]) => g === cur)?.[2] || [];
  const areas = classic ? (list.length > 1 ? (
    <nav className="areas" aria-label="Sections">
      {list.map(([k, label]) => (
        <button key={k} className="area" aria-current={area === k ? 'page' : undefined} onClick={() => go(k)}>{label}</button>
      ))}
    </nav>
  ) : null) : (
    <>
      {groups.length > 1 && <nav className="areas" aria-label="Sections">
        {groups.map(([g, label, tabs]) => (
          <button key={g} className="area" aria-current={cur === g ? 'page' : undefined} onClick={() => go(tabs[0][0])}>{label}</button>
        ))}
      </nav>}
      {subTabs.length > 1 && <nav className="areas sub-areas" aria-label="Pages">
        {subTabs.map(([k, label]) => (
          <button key={k} className="area" aria-current={area === k ? 'page' : undefined} onClick={() => go(k)}>{label}</button>
        ))}
      </nav>}
    </>
  );
  const account = (
    <div className="account">
      <button className="btn small" onClick={() => setShowAccount((v) => !v)} aria-expanded={showAccount} title="Your account">
        <span aria-hidden="true">👤</span><span className="account-name">{user.name}</span>
      </button>
      {showAccount && (
        <div className="account-menu" role="dialog" aria-label="Your account">
          <b>{user.name}</b>
          <span className="faint" style={{ fontSize: 12.5 }}>@{user.username} · {user.roles.map((r) => ROLE_LABELS[r]).join(', ')}</span>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13.5 }}><input type="checkbox" checked={classic} onChange={(e) => setMenu(e.target.checked)} /> Classic menu (the old list of sections)</label>
          <Account onClose={() => setShowAccount(false)} />
          <button className="btn" onClick={logout}>Sign out</button>
        </div>
      )}
    </div>
  );
  const shell = { user, areas, account };
  const sub = subTabs.find(([k]) => k === area)?.[1];
  const title = classic ? (list.find(([k]) => k === area)?.[1] || 'Mariam Coffee') : [groups.find(([g]) => g === cur)?.[1], sub].filter(Boolean).join(' · ') || 'Mariam Coffee';
  if (area === 'reports') return <App shell={shell} />;
  const View = { clock: Clock, accounting: Accounting, finance: Finance, inventory: Inventory, customers: Customers, purchases: Purchases, tillchecks: TillChecks, mypay: MyPay, issues: Issues, topay: ToPay, suppliers: Suppliers, productcosts: ProductCosts, salaries: Salaries, teampay: Salaries, schedule: Schedule, attendance: Attendance, team: Team, website: WebsiteEditor, settings: Settings }[area];
  return (
    <>
      <Header title={`Mariam Coffee · ${title}`} subtitle={`Signed in as ${user.name}`} areas={areas} account={account} />
      <main>
        {isViewOnly(user) && <div className="banner info" role="status" style={{ marginBottom: 12 }}><span>👁 View-only account: you can see everything here, but not change it.</span></div>}
        {View ? <View user={user} go={go} /> : null}
      </main>
      <TableTools />
    </>
  );
}
