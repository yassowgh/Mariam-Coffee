import { useEffect, useState } from 'react';
import { strToU8, zipSync } from 'fflate';
import ps1 from '../../pos-uploader/MariamCoffeeUploader.ps1?raw';
import readme from '../../pos-uploader/README.txt?raw';
import vbs from '../../pos-uploader/run-hidden.vbs?raw';
import installBat from '../../pos-uploader/install.bat?raw';
import nowBat from '../../pos-uploader/upload-now.bat?raw';
import uninstallBat from '../../pos-uploader/uninstall.bat?raw';
import { api, distFmt, getLocation, toLocal } from '../lib/api.js';
import DataTable from '../components/DataTable.jsx';
import { longDate } from '../format.js';

/** "41.0082, 28.9784" or a Google Maps link -> { lat, lng } */
function parseCoords(text) {
  const s = String(text || '');
  // the place pin (!3d…!4d…) first: the "@" numbers are only where the map view is centred
  const m = /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/.exec(s) || /[?&](?:q|query|ll)=(-?\d+\.\d+),\s*(-?\d+\.\d+)/.exec(s)
    || /@(-?\d+\.\d+),(-?\d+\.\d+)/.exec(s) || /^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(s);
  return m ? { lat: Number(m[1]), lng: Number(m[2]) } : null;
}

export default function Settings({ go }) {
  return (
    <div className="stack">
      <div className="card" style={{ borderColor: 'var(--accent)' }}>
        <div className="card-head">
          <div><h2>Website texts, menu and photos</h2><p>Change the texts, the menu (items, descriptions, photos) and the photos of mariamcoffeeshop.com and of the table QR page.</p></div>
          <button className="btn primary" onClick={() => go?.('website')}>Open the website editor →</button>
        </div>
      </div>
      <Site />
      <GoogleReviews />
      <AiProviders />
      <EmailSetup />
      <PosUploader />
      <DriveSetup />
      <Integrations />
      <Activity />
    </div>
  );
}

/** Live Google reviews on the website: the owner's Google API key (Places API (New)) and the café's Google place. */
function GoogleReviews() {
  const [cfg, setCfg] = useState(null);
  const [key, setKey] = useState('');
  const [placeId, setPlaceId] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const load = () => api('reviews/config').then(setCfg).catch((e) => setMsg({ ok: false, text: e.message }));
  useEffect(() => { load(); }, []);
  async function save(e) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try {
      const r = await api('reviews/config', { method: 'PUT', body: { key: key.trim() || undefined, placeId: placeId.trim() || undefined } });
      setMsg({ ok: true, text: `Connected to “${r.name || r.placeId}”${r.address ? `, ${r.address}` : ''}. The latest 5-star reviews now show on the website (updated every 6 hours).` });
      setKey(''); load();
    } catch (x) { setMsg({ ok: false, text: x.message }); }
    setBusy(false);
  }
  async function remove() {
    if (!confirm('Stop showing Google reviews on the website?')) return;
    await api('reviews/config', { method: 'DELETE' }).catch(() => {});
    load();
  }
  return (
    <div className="card">
      <div className="card-head"><div><h2>Google reviews on the website</h2>
        <p>Shows your Google rating and the latest 5-star reviews above “Visit us”. Google gives at most 5 reviews to websites, so the site shows the 5-star ones among them, newest first.</p></div></div>
      {cfg?.connected && <p className="notice">Connected: <b>{cfg.name || cfg.placeId}</b>{cfg.address ? ` · ${cfg.address}` : ''} · key ending in {cfg.keyEnd}</p>}
      <details style={{ margin: '8px 0' }}><summary style={{ cursor: 'pointer', fontWeight: 600 }}>How to get the key (5 minutes, once)</summary>
        <ol style={{ fontSize: 14, lineHeight: 1.6 }}>
          <li>Open <a href="https://console.cloud.google.com/" target="_blank" rel="noreferrer">console.cloud.google.com</a> with your Google account and create a project (e.g. “Mariam website”).</li>
          <li>Billing: add a card. Google gives a free monthly allowance; the website uses about 400 requests a month, well inside it.</li>
          <li>Search “Places API (New)” → Enable.</li>
          <li>APIs &amp; Services → Credentials → Create credentials → API key. Restrict it to “Places API (New)”.</li>
          <li>Paste the key below and press Connect.</li>
        </ol>
      </details>
      <form onSubmit={save} className="form-grid">
        <label className="field"><span>Google API key{cfg?.connected ? ' (leave empty to keep the current one)' : ''}</span><input value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" placeholder="AIza…" /></label>
        <label className="field"><span>Google Place ID (optional: found automatically)</span><input value={placeId} onChange={(e) => setPlaceId(e.target.value)} placeholder={cfg?.placeId || 'ChIJ…'} /></label>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn primary" disabled={busy || (!key.trim() && !cfg?.connected)}>{busy ? 'Connecting…' : cfg?.connected ? 'Save' : 'Connect'}</button>
          {cfg?.connected && <button type="button" className="btn ghost" onClick={remove}>Disconnect</button>}
        </div>
      </form>
      {msg && <div className={'banner ' + (msg.ok ? 'ok' : 'bad')} role="status" style={{ marginTop: 8 }}><span>{msg.text}</span></div>}
    </div>
  );
}

/** Free AI keys from several companies, used in turn when one reaches its daily limit. */
function AiProviders() {
  const [st, setSt] = useState(null);
  const [edit, setEdit] = useState({}); // id -> { key, model }
  const [msg, setMsg] = useState(null);
  const [test, setTest] = useState({});
  const load = () => api('ai-providers').then((r) => { setSt(r); setEdit({}); }).catch((e) => setMsg({ ok: false, text: e.message }));
  useEffect(() => { load(); }, []);
  if (!st) return msg ? <div className="error">{msg.text}</div> : null;
  const order = [...st.order, ...st.providers.filter((p) => p.connected && !st.order.includes(p.id)).map((p) => p.id)];
  async function save(keys, newOrder) {
    setMsg(null);
    try { await api('ai-providers', { method: 'PUT', body: { keys, order: newOrder || order } }); await load(); setMsg({ ok: true, text: 'Saved.' }); } catch (e) { setMsg({ ok: false, text: e.message }); }
  }
  async function runTest(id) {
    setTest((t) => ({ ...t, [id]: 'Testing…' }));
    try { const r = await api('ai-providers', { method: 'POST', body: { action: 'test', id } }); setTest((t) => ({ ...t, [id]: r.ok ? `Works ✓ (answer: ${r.answer})` : `Not working: ${r.error}` })); } catch (e) { setTest((t) => ({ ...t, [id]: e.message })); }
  }
  const move = (id, d) => { const o = [...order]; const i = o.indexOf(id), j = i + d; if (j < 0 || j >= o.length) return; [o[i], o[j]] = [o[j], o[i]]; save({}, o); };
  const used = (id) => { const u = st.usage[id]; if (!u) return 'not used today'; return `${(u.text || 0) + (u.vision || 0)} today${u.exhausted ? ' · daily limit reached' : ''}`; };
  return (
    <div className="card">
      <div className="card-head"><div><h2>AI providers</h2>
        <p>The AI reads invoices and written conditions. Cloudflare AI is used first (free daily allowance). Add free keys from other companies below: when one reaches its daily limit, the next one is used automatically. Keys are stored on the server and never shown again.</p></div></div>
      {msg && <div className={'banner ' + (msg.ok ? 'ok' : 'bad')} role="status"><span>{msg.text}</span></div>}
      <ol className="ai-chain">
        {st.claude && <li><b>Claude</b> <span className="pill ok">connected</span> <small className="muted">{used('claude')}</small></li>}
        <li><b>Cloudflare AI</b> {st.workers ? <span className="pill ok">connected</span> : <span className="pill">not available</span>} <small className="muted">{used('workers')}</small></li>
        {order.map((id, i) => { const p = st.providers.find((x) => x.id === id); return (
          <li key={id}><b>{p.label}</b> <span className="pill ok">connected</span> <small className="muted">{used(id)}</small>
            <button className="btn small ghost" onClick={() => move(id, -1)} disabled={i === 0} aria-label="Earlier">↑</button><button className="btn small ghost" onClick={() => move(id, 1)} disabled={i === order.length - 1} aria-label="Later">↓</button></li>
        ); })}
      </ol>
      <div className="stack" style={{ gap: 12 }}>
        {st.providers.map((p) => {
          const e = edit[p.id] || {};
          return (
            <div key={p.id} className="text-edit">
              <div className="text-edit-head"><b>{p.label}</b>{p.connected ? <span className="pill ok">key …{p.keyEnd}</span> : <span className="pill">no key</span>}<small className="muted">{p.note}</small></div>
              <div className="form-grid">
                <label className="field"><span>API key {p.connected ? '(leave empty to keep the saved one)' : ''}</span><input type="password" autoComplete="off" value={e.key || ''} onChange={(ev) => setEdit({ ...edit, [p.id]: { ...e, key: ev.target.value } })} placeholder={p.connected ? '•••••••• saved' : 'Paste the key'} /></label>
                <label className="field"><span>Model (optional)</span><input value={e.model ?? p.model} onChange={(ev) => setEdit({ ...edit, [p.id]: { ...e, model: ev.target.value } })} placeholder={p.defaultModel} /></label>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 6 }}>
                <button className="btn small primary" disabled={!e.key && !(p.connected && e.model !== undefined)} onClick={() => save({ [p.id]: { key: e.key || '', model: e.model ?? p.model } })}>Save</button>
                {p.connected && <button className="btn small" onClick={() => runTest(p.id)}>Test</button>}
                {p.connected && <button className="btn small ghost" onClick={() => { if (confirm(`Remove the ${p.label} key?`)) save({ [p.id]: { remove: true } }); }}>Remove</button>}
                <a className="btn small ghost" href={p.signup} target="_blank" rel="noreferrer">Get a free key ↗</a>
                {test[p.id] && <small className={/Works/.test(test[p.id]) ? '' : 'muted'}>{test[p.id]}</small>}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Site() {
  const [site, setSite] = useState(null);
  const [f, setF] = useState({ name: 'Mariam Coffee', coords: '', radius: 100 });
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api('site').then(({ site }) => {
      setSite(site);
      if (site) setF({ name: site.name, coords: `${site.lat}, ${site.lng}`, radius: site.radius });
    }).catch((e) => setMsg({ ok: false, text: e.message }));
  }, []);
  async function here() {
    setBusy(true);
    setMsg(null);
    try {
      const p = await getLocation();
      setF((x) => ({ ...x, coords: `${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}` }));
      setMsg({ ok: true, text: `Location found (accuracy ±${Math.round(p.accuracy)} m). Check it on the map, then save.` });
    } catch (e) { setMsg({ ok: false, text: e.message }); } finally { setBusy(false); }
  }
  async function save(e) {
    e.preventDefault();
    const c = parseCoords(f.coords);
    if (!c) { setMsg({ ok: false, text: 'Paste coordinates like “41.0082, 28.9784” or a Google Maps link with the location in it.' }); return; }
    try {
      const r = await api('site', { method: 'PUT', body: { ...c, name: f.name, radius: Number(f.radius) } });
      setSite(r.site);
      setF((x) => ({ ...x, coords: `${r.site.lat}, ${r.site.lng}` }));
      setMsg({ ok: true, text: 'Saved. Baristas can now clock in only within this distance.' });
    } catch (x) { setMsg({ ok: false, text: x.message }); }
  }
  const c = parseCoords(f.coords);
  return (
    <form className="card form-card" onSubmit={save}>
      <div className="card-head">
        <div><h2>Café location for clock-in</h2>
          <p>Baristas can clock in and out only when their phone is within the allowed distance of this point. {site?.isDefault ? <>Now using <b>Mariam Coffee Shop’s pin on Google Maps</b>. Save here to change it.</> : site ? <>Saved {longDate(site.updatedAt.slice(0, 10))}.</> : null}</p></div>
      </div>
      <p className="notice" style={{ margin: '0 0 12px' }}>To change it: stand inside the café with your phone and tap <b>Use my current location</b>. Or, in Google Maps, long-press the café, copy the numbers shown (like 41.0082, 28.9784) and paste them here.</p>
      <div className="form-grid">
        <label className="field"><span>Name</span><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={80} /></label>
        <label className="field wide"><span>Coordinates or Google Maps link</span>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input value={f.coords} onChange={(e) => setF({ ...f, coords: e.target.value })} placeholder="41.0082, 28.9784" style={{ flex: 1, minWidth: 200 }} />
            <button type="button" className="btn" onClick={here} disabled={busy}>{busy ? 'Finding…' : '📍 Use my current location'}</button>
          </div></label>
        <label className="field"><span>Allowed distance (metres)</span>
          <input type="number" min={20} max={2000} step={10} value={f.radius} onChange={(e) => setF({ ...f, radius: e.target.value })} /></label>
        <div className="field"><span>Check</span>
          {c ? <a className="btn" href={`https://www.google.com/maps?q=${c.lat},${c.lng}`} target="_blank" rel="noreferrer">Open in Google Maps ↗</a> : <span className="faint">–</span>}</div>
      </div>
      <p className="faint" style={{ fontSize: 12.5 }}>Phone GPS indoors is often 10–50 m off, so 100 m is a sensible start. Clock-ins with poorer accuracy than ±150 m are refused. A refused attempt is recorded in the activity log with the distance.</p>
      {msg && <div className={'banner ' + (msg.ok ? 'ok' : 'bad')} role="status"><span>{msg.text}</span></div>}
      <button className="btn primary big" type="submit">Save location</button>
    </form>
  );
}

/** The program for the POS computer: uploads the ASEAL sales tables every 30 minutes. */
function PosUploader() {
  const [st, setSt] = useState(null);
  const [msg, setMsg] = useState(null);
  const load = () => api('upload-token').then(setSt).catch((e) => setMsg({ ok: false, text: e.message }));
  useEffect(() => { load(); }, []);
  async function download() {
    if (st?.exists && !confirm('This makes a new key. A POS computer that uses the old key stops uploading until you install the new download there. Continue?')) return;
    try {
      const { token } = await api('upload-token', { method: 'POST' });
      const crlf = (t) => t.replace(/\r?\n/g, '\r\n');
      const config = JSON.stringify({ site: location.origin + import.meta.env.BASE_URL.replace(/\/$/, ''), token, everyMinutes: 30, dbFolder: '' }, null, 2);
      const zip = zipSync({ MariamCoffeeUploader: {
        'MariamCoffeeUploader.ps1': strToU8(crlf(ps1)), 'run-hidden.vbs': strToU8(crlf(vbs)), 'install.bat': strToU8(crlf(installBat)),
        'upload-now.bat': strToU8(crlf(nowBat)), 'uninstall.bat': strToU8(crlf(uninstallBat)), 'README.txt': strToU8(crlf(readme)), 'config.json': strToU8(config),
      } });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([zip], { type: 'application/zip' }));
      a.download = 'MariamCoffee-POS-uploader-v3.zip';
      document.body.appendChild(a); a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      setMsg({ ok: true, text: 'Downloaded. Copy the zip to the POS computer, unzip it and double-click install.bat.' });
      load();
    } catch (e) { setMsg({ ok: false, text: e.message }); }
  }
  async function remove() {
    if (!confirm('Remove the key? The POS computer stops uploading.')) return;
    try { await api('upload-token', { method: 'DELETE' }); load(); } catch (e) { setMsg({ ok: false, text: e.message }); }
  }
  const last = st?.lastUpload;
  return (
    <div className="card">
      <div className="card-head"><div><h2>POS automatic upload</h2>
        <p>A small Windows program for the POS computer. Every 30 minutes it copies the ASEAL sales tables and uploads them here, so the reports update by themselves. It only reads the ASEAL files.</p></div></div>
      {st && (
        <p className="notice" style={{ margin: '0 0 12px' }}>
          {st.exists ? <>Upload key made {longDate(st.createdAt.slice(0, 10))}. </> : <b>No POS computer set up yet. </b>}
          {last?.uploadedAt && <>Last sales upload: <b>{longDate(toLocal(last.uploadedAt).date)} {toLocal(last.uploadedAt).time}</b>{last.auto ? ' (automatic, from the POS)' : ' (by hand)'}.</>}
          {st.tillUpload?.uploadedAt && <> Last till upload: <b>{longDate(toLocal(st.tillUpload.uploadedAt).date)} {toLocal(st.tillUpload.uploadedAt).time}</b>.</>}
        </p>
      )}
      {st && (
        <div className="notice" style={{ margin: '0 0 12px', display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <span>Program on the POS computer: <b>{st.installed ? `version ${st.installed.version}` : 'version 2 or older (no automatic updates)'}</b>{st.installed?.at ? ` · checked ${longDate(toLocal(st.installed.at).date)} ${toLocal(st.installed.at).time}` : ''}. Latest: <b>version {st.latest || '–'}</b>.</span>
          <label className="check" style={{ display: 'inline-flex', gap: 6 }}>
            <input type="checkbox" checked={st.autoUpdate} onChange={async (e) => { try { await api('upload-token', { method: 'PATCH', body: { autoUpdate: e.target.checked } }); load(); } catch (x) { setMsg({ ok: false, text: x.message }); } }} />
            Update it automatically (from version 3 on, nothing to install again)
          </label>
        </div>
      )}
      <ol style={{ margin: '0 0 12px', paddingLeft: 20, fontSize: 13.5, display: 'grid', gap: 4 }}>
        <li>Tap <b>Download the POS program</b> (it includes this café’s upload key).</li>
        <li>Copy the zip to the POS computer (USB stick or email), unzip it, e.g. to <code>C:\MariamCoffeeUploader</code>.</li>
        <li>Double-click <b>install.bat</b>. It finds the ASEAL database, uploads once and then every 30 minutes.</li>
      </ol>
      {msg && <div className={'banner ' + (msg.ok ? 'ok' : 'bad')} role="status"><span>{msg.text}</span></div>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button className="btn primary" onClick={download}>⬇ Download the POS program</button>
        {st?.exists && <button className="btn ghost" onClick={remove}>Remove the key</button>}
      </div>
    </div>
  );
}

/** Google Drive folder of invoices, read every hour: by its public link (no setup), or with a Google service account. */
function DriveSetup() {
  const [st, setSt] = useState(null);
  const [key, setKey] = useState('');
  const [folder, setFolder] = useState('');
  const [mode, setMode] = useState('public');
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = () => api('drive-invoices/setup').then((r) => { setSt(r); if (r.mode) setMode(r.mode); if (r.folderId) setFolder(`https://drive.google.com/drive/folders/${r.folderId}`); }).catch((e) => setMsg({ ok: false, text: e.message }));
  useEffect(() => { load(); }, []);
  async function save(e) {
    e.preventDefault(); setBusy(true); setMsg(null);
    try {
      const r = await api('drive-invoices/setup', { method: 'PUT', body: { mode, folder, ...(mode === 'account' && key ? { key } : {}) } });
      setKey('');
      setMsg({ ok: true, text: `Connected${r.files != null ? `: ${r.files} files found` : ''}. The folder is read every hour (6 files an hour); the first runs go through what is in it now.` });
      load();
    } catch (x) { setMsg({ ok: false, text: x.message }); } finally { setBusy(false); }
  }
  async function readFile(e) { const f = e.target.files[0]; if (f) setKey(await f.text()); e.target.value = ''; }
  const keyInfo = () => { try { return JSON.parse(key).client_email || 'not a service-account key'; } catch { return 'not a valid .json key'; } };
  return (
    <div className="card">
      <div className="card-head"><div><h2>Google Drive invoices</h2>
        <p>Every hour the website reads new invoices and payment slips (photos or PDFs) in a Google Drive folder and its sub-folders. Clear ones are saved as paid with their goods added to the stock; a payment slip marks its open cost as paid; costs already recorded are not added again; unclear ones are emailed to the management. Find them in Accounting → Google Drive.</p></div></div>
      {st?.folderId && <p className="notice" style={{ margin: '0 0 12px' }}>Connected {st.mode === 'public' ? 'by the public link' : <>as <b>{st.client_email}</b></>} · folder <code>{st.folderId}</code>.</p>}
      <form onSubmit={save} className="stack" style={{ gap: 8 }}>
        <div className="seg" role="group" aria-label="How">
          <button type="button" aria-pressed={mode === 'public'} onClick={() => setMode('public')}>Public link (no setup)</button>
          <button type="button" aria-pressed={mode === 'account'} onClick={() => setMode('account')}>Google service account</button>
        </div>
        {mode === 'public'
          ? <p className="muted" style={{ margin: 0, fontSize: 13.5 }}>In Google Drive: the folder → Share → General access → <b>Anyone with the link</b> (Viewer). Then paste its link below. Anyone who has the link can see the invoices, so share the link only with people you trust.</p>
          : <details open={!st?.client_email}><summary><b>How to make a service account (about 10 minutes, once)</b></summary>
            <ol style={{ margin: '8px 0', paddingLeft: 20, fontSize: 13.5, display: 'grid', gap: 4 }}>
              <li>Open <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noreferrer">console.cloud.google.com</a> and create a project, e.g. “Mariam Coffee”.</li>
              <li>Turn on <a href="https://console.cloud.google.com/apis/library/drive.googleapis.com" target="_blank" rel="noreferrer">Google Drive API</a> → <b>Enable</b>.</li>
              <li><a href="https://console.cloud.google.com/iam-admin/serviceaccounts/create" target="_blank" rel="noreferrer">Create a service account</a> (no roles) → Keys → Add key → JSON.</li>
              <li>Share the folder with the account’s email (…iam.gserviceaccount.com) as <b>Viewer</b>, then choose the .json file below.</li>
            </ol></details>}
        {mode === 'account' && <label className="field"><span>Service-account key (.json file){st?.client_email ? ' — leave empty to keep the current one' : ''}</span>
          <input type="file" accept=".json,application/json" onChange={readFile} />{key && <small className="muted">Key loaded ({keyInfo()}).</small>}</label>}
        <label className="field"><span>Folder link</span><input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="https://drive.google.com/drive/folders/…" required /></label>
        {msg && <div className={'banner ' + (msg.ok ? 'ok' : 'bad')} role="status"><span>{msg.text}</span></div>}
        <div><button className="btn primary" disabled={busy || (mode === 'account' && !key && !st?.client_email)}>{busy ? 'Checking the folder…' : 'Save and check'}</button></div>
      </form>
    </div>
  );
}

/** Other systems that send data here (MAPOS). Messages are kept as received until their format is mapped. */
function Integrations() {
  const [d, setD] = useState(null);
  const [made, setMade] = useState(null);
  const [msg, setMsg] = useState('');
  const load = () => api('integration-keys').then(setD).catch((e) => setMsg(e.message));
  useEffect(() => { load(); }, []);
  if (!d) return null;
  return (
    <div className="card">
      <div className="card-head"><div><h2>MAPOS connection</h2>
        <p>Give MAPOS this address and key. Everything MAPOS sends is kept as it arrives, so its format can be checked and connected to the reports, stock and customers. It changes nothing in the sales or costs until then.</p></div></div>
      {msg && <div className="banner bad"><span>{msg}</span></div>}
      <div className="notice" style={{ margin: '0 0 12px' }}>
        <b>MAPOS on the café computer:</b>{' '}
        {!d.discovery ? 'not checked yet. The POS uploader (version 4) checks once a day where MAPOS is installed and what database it uses (names and sizes only).'
          : <>checked {new Date(d.discovery.receivedAt).toLocaleString('en-GB')} on {d.discovery.computer}. {d.discovery.installed?.length ? `Installed: ${[].concat(d.discovery.installed).map((x) => `${x.name} ${x.version || ''}`).join(', ')}. ` : 'No MAPOS installation in the Windows program list. '}
            {[].concat(d.discovery.folders || []).length ? `Folders: ${[].concat(d.discovery.folders).join(', ')}. ` : 'No MAPOS folder found. '}
            {[].concat(d.discovery.services || []).length ? `Database services: ${[].concat(d.discovery.services).map((x) => `${x.display || x.name} (${x.status})`).join(', ')}.` : ''}
            {[].concat(d.discovery.files || []).length > 0 && <details><summary>{[].concat(d.discovery.files).length} files</summary><pre style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>{[].concat(d.discovery.files).map((f) => `${f.path}  ${Math.round(f.bytes / 1024)} KB  ${f.changed}`).join('\n')}</pre></details>}</>}
      </div>
      {d.sources.map((s) => (
        <div key={s.source} className="stack" style={{ gap: 8 }}>
          <p className="notice" style={{ margin: 0 }}>Address: <code>{s.url}</code> · key in the header <code>x-api-key</code> (or <code>Authorization: Bearer …</code>).<br />
            {s.hasKey ? <>Key made {longDate(s.createdAt.slice(0, 10))}. </> : <b>No key yet. </b>}
            {s.count ? <>Received {s.count} message{s.count === 1 ? '' : 's'}, last {new Date(s.last).toLocaleString('en-GB')}.</> : 'Nothing received yet.'}</p>
          {made?.source === s.source && <div className="banner ok"><span>New key (shown only once, send it to MAPOS): <code style={{ userSelect: 'all' }}>{made.key}</code></span></div>}
          <div><button className="btn" onClick={async () => { if (s.hasKey && !confirm('Make a new key? The old key stops working.')) return; try { const r = await api('integration-keys/' + s.source, { method: 'POST' }); setMade({ source: s.source, key: r.key }); load(); } catch (x) { setMsg(x.message); } }}>{s.hasKey ? 'Make a new key' : 'Make the key'}</button></div>
          {s.recent.length > 0 && <details><summary>Last messages</summary>
            {s.recent.map((m) => <div key={m.id} style={{ borderTop: '1px solid var(--line)', padding: '6px 0', fontSize: 12.5 }}>
              <b>{new Date(m.received_at).toLocaleString('en-GB')}</b> · {m.method} {m.path} · {m.content_type || 'no type'} · {m.bytes} bytes
              {m.body && <pre style={{ whiteSpace: 'pre-wrap', maxHeight: 160, overflow: 'auto', margin: '4px 0 0' }}>{m.body}</pre>}</div>)}
          </details>}
        </div>
      ))}
    </div>
  );
}

function EmailSetup() {
  const [st, setSt] = useState(null);
  const [key, setKey] = useState('');
  const [from, setFrom] = useState('');
  const [msg, setMsg] = useState(null);
  const load = () => api('email-settings').then((r) => { setSt(r); setFrom(r.from || ''); }).catch((e) => setMsg({ ok: false, text: e.message }));
  useEffect(() => { load(); }, []);
  async function save(e) {
    e.preventDefault();
    try {
      await api('email-settings', { method: 'PUT', body: { ...(key ? { key } : {}), from } });
      setKey(''); setMsg({ ok: true, text: 'Saved.' }); load();
    } catch (x) { setMsg({ ok: false, text: x.message }); }
  }
  async function test() {
    setMsg(null);
    try { const r = await api('email-test', { method: 'POST' }); setMsg({ ok: true, text: `Test email sent to ${r.to}. Check the inbox (and spam).` }); } catch (x) { setMsg({ ok: false, text: x.message }); }
  }
  const verified = (st?.domains || []).filter((d) => d.status === 'verified');
  return (
    <form className="card form-card" onSubmit={save}>
      <div className="card-head"><div><h2>Email</h2><p>Emails to staff (schedules, sign-in details) are sent through Resend.</p></div></div>
      {st && (
        <p className="notice" style={{ margin: '0 0 12px' }}>
          {st.configured ? <>API key saved (ending …{st.keyEnd}). </> : <b>No API key yet. </b>}
          {st.domains ? (verified.length ? <>Verified domain: <b>{verified.map((d) => d.name).join(', ')}</b>. Use an address at it as “from”.</>
            : <><b>No verified domain in Resend yet</b>: Resend only delivers to your own Resend account address until you add and verify a domain (resend.com → Domains).{st.domains.length ? ` Waiting: ${st.domains.map((d) => `${d.name} (${d.status})`).join(', ')}.` : ''}</>)
            : st.domainsError ? <>Could not check domains ({st.domainsError}).</> : null}
        </p>
      )}
      <div className="form-grid">
        <label className="field"><span>{st?.configured ? 'Replace the API key' : 'Resend API key'}</span><input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="re_…" autoComplete="off" /></label>
        <label className="field"><span>From</span><input value={from} onChange={(e) => setFrom(e.target.value)} placeholder="Mariam Coffee <team@yourdomain.com>" /></label>
      </div>
      {msg && <div className={'banner ' + (msg.ok ? 'ok' : 'bad')} role="status" style={{ marginTop: 12 }}><span>{msg.text}</span></div>}
      <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
        <button className="btn primary" type="submit">Save</button>
        <button className="btn" type="button" onClick={test} disabled={!st?.configured}>Send a test email to me</button>
      </div>
    </form>
  );
}

const ACTIONS = {
  'clock.in': 'Clocked in', 'clock.out': 'Clocked out', 'clock.in.refused': 'Clock-in refused (too far)', 'clock.out.refused': 'Clock-out refused (too far)',
  'expense.create': 'Expense added', 'expense.delete': 'Expense removed', 'fixed.import': 'Fixed costs imported', 'fixed.update': 'Fixed cost changed',
  'fixed.delete': 'Fixed cost removed', 'fixed.delete-month': 'Fixed costs of a month removed', 'shift.create': 'Shifts added', 'shift.update': 'Shift changed',
  'shift.delete': 'Shift removed', 'shift.clear': 'Shifts cleared', 'attendance.create': 'Clock record added by hand', 'attendance.update': 'Clock record corrected',
  'attendance.delete': 'Clock record deleted', 'account.create': 'Account created', 'account.update': 'Account changed', 'account.password': 'Password changed',
  'account.bootstrap': 'Owner account created', 'settings.site': 'Café location changed', 'settings.email': 'Email settings changed', 'schedule.email': 'Schedules emailed', 'account.email': 'Sign-in details emailed', 'plan.parse': 'Conditions read by AI', 'expense.import': 'Records imported', 'expense.update': 'Record changed', 'expense.paid': 'Record marked paid', 'category.create': 'Expense item added', 'category.update': 'Expense item changed',
};

function Activity() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api('activity').then((d) => setRows(d.activity)).catch((e) => setError(e.message)); }, []);
  const detail = (r) => {
    try {
      const d = JSON.parse(r.detail);
      if (d && typeof d === 'object') {
        if ('dist' in d) return `distance ${distFmt(d.dist)}${d.acc ? `, GPS ±${d.acc} m` : ''}`;
        return Object.entries(d).filter(([k]) => !['lat', 'lng', 'updatedAt'].includes(k)).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ');
      }
    } catch { /* plain text */ }
    return r.detail;
  };
  return (
    <div className="card">
      <div className="card-head"><div><h2>Activity log</h2><p>The last 300 changes and clock-ins, newest first.</p></div></div>
      {error && <div className="error" role="alert">{error}</div>}
      {rows == null ? <p className="muted">Loading…</p> : (
        <DataTable rows={rows.map((r) => ({ ...r, key: r.id, what: ACTIONS[r.action] || r.action, info: detail(r) }))} exportName="activity" defaultSort={{ key: 'at', dir: 'desc' }} pageSize={50}
          filters={{ search: 'what' }}
          columns={[
            { key: 'at', label: 'When', render: (r) => `${longDate(toLocal(r.at).date)} ${toLocal(r.at).time}`, csv: (r) => r.at },
            { key: 'user_name', label: 'Who', fmt: (v) => v || '–' },
            { key: 'what', label: 'What', cls: (r) => (/refused/.test(r.action) ? 'down' : '') },
            { key: 'info', label: 'Details', render: (r) => <span className="wrap-cell">{r.info}</span> },
          ]} />
      )}
    </div>
  );
}
