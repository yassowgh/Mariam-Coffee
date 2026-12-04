// Cloudflare Worker: serves the app (static assets) and stores the last
// uploaded database so everyone who opens the site sees the same data.
//
//   GET /api/data  -> the saved ZIP of the Paradox tables (404 if none)
//   PUT /api/data  -> replace it; requires the upload password in X-Upload-Password
//   POST /api/auth -> 204 if X-Upload-Password is right, 401 otherwise
//   GET/PUT /api/costs -> product cost settings (JSON); PUT requires the password
//   Anyone can view the sales reports. Saving needs the owner's sign-in or the upload password.
//   Staff features (accounts, expenses, fixed costs, shifts, clock-in) live in staff.js.
//
// Password: set the secret UPLOAD_PASSWORD (Settings -> Variables and Secrets) to
// override; otherwise it is checked against UPLOAD_PASSWORD_SHA256 from wrangler.jsonc.

import { STAFF_ROUTES, currentUser, handleStaff, isOwner } from './staff.js';
import { safeEqual, sha256Hex } from './auth.js';
import { salesRange } from './dataset.js';
import { handleMenu, refreshMenuPrices } from './menu.js';
import { handleContent, handleMedia, load as loadContent, withContent } from './content.js';
import { handleBestSellers, handleReviews, llmsTxt, renderSite, robotsTxt, siteLang, siteMenu, sitemapXml } from './site.js';

const KEY = 'dataset';
const MAX_BYTES = 24 * 1024 * 1024; // Workers KV value limit is 25 MiB

async function passwordOk(env, given) {
  if (!given) return false;
  if (env.UPLOAD_PASSWORD) return safeEqual(await sha256Hex(given), await sha256Hex(env.UPLOAD_PASSWORD));
  if (env.UPLOAD_PASSWORD_SHA256) return safeEqual(await sha256Hex(given), env.UPLOAD_PASSWORD_SHA256.toLowerCase());
  return false;
}

const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});

/** Reading the sales data: signed in as owner, manager or accountant (finance). */
async function salesReader(request, env) {
  const me = await currentUser(request, env).catch(() => null);
  const roles = String(me?.roles || '').split(',');
  return !!me && (roles.includes('owner') || roles.includes('manager') || roles.includes('accountant'));
}

/** Saving: owner signed in, the upload password, or the POS computer's upload key. */
async function allowed(request, env) {
  const me = await currentUser(request, env).catch(() => null);
  if (isOwner(me)) return true;
  const token = request.headers.get('x-upload-token');
  if (token && env.DB) {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'uploadToken'").first().catch(() => null);
    const saved = row ? JSON.parse(row.value) : null;
    if (saved?.hash && safeEqual(await sha256Hex(token), saved.hash)) return true;
  }
  return passwordOk(env, request.headers.get('x-upload-password'));
}

async function handleData(request, env, ctx) {
  if (!env.DATA) return json({ error: 'Storage is not configured on this deployment.' }, 503);

  if (request.method === 'GET' || request.method === 'HEAD') {
    // the sales are private: only managers, finance and the owner, signed in
    if (!(await salesReader(request, env))) return json({ error: 'Sign in as a manager, accountant or owner to see the sales.', signIn: true }, 401);
    const { value, metadata } = await env.DATA.getWithMetadata(KEY, { type: 'arrayBuffer' });
    if (!value) return json({ error: 'No saved data yet.' }, 404);
    return new Response(request.method === 'HEAD' ? null : value, {
      headers: {
        'content-type': 'application/zip',
        'content-length': String(value.byteLength),
        'x-meta': encodeURIComponent(JSON.stringify(metadata || {})),
        'cache-control': 'no-store',
      },
    });
  }

  if (request.method === 'PUT') {
    if (!(await allowed(request, env))) {
      return json({ error: 'Wrong password. The data was not saved.' }, 401);
    }
    const body = await request.arrayBuffer();
    if (!body.byteLength) return json({ error: 'Empty upload.' }, 400);
    if (body.byteLength > MAX_BYTES) return json({ error: `Upload is ${(body.byteLength / 1048576).toFixed(1)} MB; the limit is 24 MB.` }, 413);
    let meta = {};
    try { meta = JSON.parse(decodeURIComponent(request.headers.get('x-meta') || '%7B%7D')); } catch { /* ignore */ }
    const metadata = {
      uploadedAt: new Date().toISOString(),
      name: String(meta.name || '').slice(0, 120),
      auto: request.headers.get('x-upload-token') ? true : undefined,
      from: String(meta.from || '').slice(0, 10),
      to: String(meta.to || '').slice(0, 10),
      bytes: body.byteLength,
      version: String(meta.version || '').slice(0, 10) || undefined,
    };
    // never replace newer sales with an older copy of the till database
    const range = await salesRange(body);
    const cur = await env.DATA.getWithMetadata(KEY, { type: 'arrayBuffer' });
    let curTo = cur.metadata?.salesTo || null;
    if (cur.value && !curTo) curTo = (await salesRange(cur.value))?.to || null;
    if (range && curTo && range.to < curTo && request.headers.get('x-replace-newer') !== 'yes') {
      return json({ error: `Not saved: this data ends on ${range.to}, but the website already has sales up to ${curTo}. The computer is probably reading an old copy of the ASEAL database.`, older: true, uploadTo: range.to, savedTo: curTo }, 409);
    }
    if (range) { metadata.salesFrom = range.from; metadata.salesTo = range.to; }
    // keep what is replaced: the previous upload, and one copy per day for 60 days
    if (cur.value) {
      const prevMeta = { ...(cur.metadata || {}), salesTo: curTo || cur.metadata?.salesTo };
      await env.DATA.put('dataset-prev', cur.value, { metadata: prevMeta });
      const day = 'dataset-bak:' + new Date().toISOString().slice(0, 10);
      if (!(await env.DATA.getWithMetadata(day)).metadata) await env.DATA.put(day, cur.value, { metadata: prevMeta, expirationTtl: 60 * 86400 });
    }
    await env.DATA.put(KEY, body, { metadata });
    // update the website menu prices from the new POS item list
    if (ctx) ctx.waitUntil(refreshMenuPrices(env, body, metadata.uploadedAt));
    // take the new sales off the inventory (recipes per menu item; see inventorySales.js)
    if (ctx && env.DB) ctx.waitUntil(import('./inventorySales.js').then(({ applySales }) => applySales(env, body)).then((r) => console.log('inventory sales', JSON.stringify(r))).catch((e) => console.error('inventory sales', e)));
    return json({ ok: true, metadata });
  }

  return json({ error: 'Method not allowed' }, 405);
}

const COSTS_KEY = 'costs';
const MAX_COSTS_BYTES = 2 * 1024 * 1024;

async function handleCosts(request, env) {
  if (!env.DATA) return json({ error: 'Storage is not configured on this deployment.' }, 503);
  if (request.method === 'GET') {
    if (!(await salesReader(request, env))) return json({ error: 'Sign in as a manager, accountant or owner.', signIn: true }, 401);
    const value = await env.DATA.get(COSTS_KEY);
    if (!value) return json({ error: 'No cost settings saved yet.' }, 404);
    return new Response(value, { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  }
  if (request.method === 'PUT') {
    if (!(await allowed(request, env))) {
      return json({ error: 'Wrong password. Costs were not saved.' }, 401);
    }
    const text = await request.text();
    if (text.length > MAX_COSTS_BYTES) return json({ error: 'Cost settings are too large.' }, 413);
    let cfg;
    try { cfg = JSON.parse(text); } catch { return json({ error: 'Invalid JSON.' }, 400); }
    if (!cfg || !Array.isArray(cfg.recipes) || typeof cfg.links !== 'object') return json({ error: 'Not a cost settings file.' }, 400);
    cfg.savedAt = new Date().toISOString();
    await env.DATA.put(COSTS_KEY, JSON.stringify(cfg));
    return json({ ok: true, savedAt: cfg.savedAt });
  }
  return json({ error: 'Method not allowed' }, 405);
}

// Security headers on every response (pages, files and API).
const SECURITY_HEADERS = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'geolocation=(self), camera=(), microphone=(), payment=()',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval' https://static.cloudflareinsights.com", // WebAssembly only (RAR reader); no eval of strings; Cloudflare Web Analytics
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://*.googleusercontent.com",
    "font-src 'self' data:",
    "connect-src 'self' https://cloudflareinsights.com",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-src https://www.google.com",
    "frame-ancestors 'none'",
    'upgrade-insecure-requests',
  ].join('; '),
};

function secure(response) {
  const r = new Response(response.body, response);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) r.headers.set(k, v);
  return r;
}

const SITE_HOST = 'mariamcoffeeshop.com';
const APP = '/management';
const OLD_HOST = 'mariam-coffee-db-reader.yassow.workers.dev';

export default {
  // every morning: email managers what is low or out of stock (see inventory.js)
  async scheduled(event, env, ctx) {
    // every hour: new invoices in the Google Drive folder (see driveInvoices.js)
    // every hour: the expenses sheet (the costs), then new documents in the Google Drive folder (attached to them)
    if (event.cron === '17 * * * *') {
      const { runDriveImport } = await import('./driveInvoices.js');
      const { syncSheet } = await import('./expenseSheet.js');
      const { jobHelpers } = await import('./staff.js');
      // done here, not left running in the background (a cron run may take up to 15 minutes)
      try {
        const h = await jobHelpers(env);
        try { console.log('expenses sheet', JSON.stringify(await syncSheet(env, h))); }
        catch (e) { console.error('expenses sheet', e); await h.setSetting(env.DB, 'expenseSheetStatus', { at: new Date().toISOString(), ok: false, error: e.message }); }
        console.log('drive invoices', JSON.stringify(await runDriveImport(env)));
      } catch (e) { console.error('hourly', e); }
      return;
    }
    const { inventoryEmail } = await import('./inventory.js');
    const { sendMany } = await import('./email.js');
    ctx.waitUntil(inventoryEmail(env, sendMany).then((r) => console.log('inventory email', JSON.stringify(r))).catch((e) => console.error('inventory email', e)));
    // purchases: remind requesters to send approved invoices, and the owner about requests waiting
    const { purchaseReminders } = await import('./purchases.js');
    ctx.waitUntil(purchaseReminders(env).then((r) => console.log('purchase reminders', JSON.stringify(r))).catch((e) => console.error('purchase reminders', e)));
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // Always use HTTPS: plain http:// links are sent to the https:// address.
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol === 'http:' && !local) {
      url.protocol = 'https:';
      return new Response(null, { status: 301, headers: { Location: url.toString() } });
    }
    // www.mariamcoffeeshop.com -> mariamcoffeeshop.com
    if (url.hostname === 'www.' + SITE_HOST) {
      url.hostname = SITE_HOST;
      return new Response(null, { status: 301, headers: { Location: url.toString() } });
    }
    // The app moved to another Cloudflare account. The old deployment forwards every API call
    // (POS uploader, old links) to the new one, so nothing is written to the old database any more.
    if (url.hostname === OLD_HOST && url.pathname.startsWith('/api/')) {
      return fetch(new Request(`https://${SITE_HOST}${url.pathname}${url.search}`, request));
    }
    // Old address (workers.dev): pages move to mariamcoffeeshop.com/management/…
    // The API keeps answering there so POS uploaders that still use the old address keep working.
    if (url.hostname.endsWith('.workers.dev') && !url.pathname.startsWith('/api/') && (request.method === 'GET' || request.method === 'HEAD')) {
      const path = url.pathname.startsWith(APP) ? url.pathname : APP + (url.pathname === '/' ? '/' : url.pathname);
      return new Response(null, { status: 301, headers: { Location: `https://${SITE_HOST}${path}${url.search}` } });
    }
    return secure(await route(request, env, url, ctx));
  },
};

// Browser caching: hashed build files never change; photos and logos rarely do.
function withCache(pathname, res) {
  let cc = null;
  if (/^\/(management\/)?assets\//.test(pathname)) cc = 'public, max-age=31536000, immutable';
  else if (/^\/(photos|brand)\//.test(pathname)) cc = 'public, max-age=604800, stale-while-revalidate=86400';
  if (!cc || res.status !== 200) return res;
  const r = new Response(res.body, res);
  r.headers.set('cache-control', cc);
  return r;
}

async function route(request, env, url, ctx) {
  // The management app calls /management/api/…; /api/… keeps working too.
  const path = url.pathname.startsWith(APP + '/api/') ? url.pathname.slice(APP.length) : url.pathname;
  if (path === '/api/data') return handleData(request, env, ctx);
  // other systems sending data (MAPOS): stored as received until their format is mapped
  if (path.startsWith('/api/integrations/')) {
    if (!env.DB || !env.DATA) return json({ error: 'Storage is not configured on this deployment.' }, 503);
    const [, , , source, ...rest] = path.split('/');
    const { handleIntegrationInbound } = await import('./integrations.js');
    return handleIntegrationInbound(request, env, source || '', rest.join('/'));
  }
  // reports from the POS uploader (what it found about MAPOS on the café computer)
  if (path === '/api/uploader/report' && request.method === 'POST') {
    if (!env.DB) return json({ error: 'Storage is not configured on this deployment.' }, 503);
    if (!(await allowed(request, env))) return json({ error: 'Wrong upload key.' }, 401);
    const text = (await request.text()).slice(0, 200000);
    let report; try { report = JSON.parse(text); } catch { return json({ error: 'Not JSON.' }, 400); }
    const kind = new URL(request.url).searchParams.get('kind') === 'mapos' ? 'maposDiscovery' : 'uploaderReport';
    await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(kind, JSON.stringify({ ...report, receivedAt: new Date().toISOString() })).run();
    return json({ ok: true });
  }
  // automatic updates of the POS uploader: the café computer asks for the latest version on each run
  if (path === '/api/uploader/latest' && request.method === 'GET') {
    if (!(await allowed(request, env))) return json({ error: 'Wrong upload key.' }, 401);
    const { default: script } = await import('../pos-uploader/MariamCoffeeUploader.ps1');
    const version = (script.match(/\$version = '(\d+)'/) || [])[1] || '0';
    const st = env.DB ? await env.DB.prepare("SELECT value FROM settings WHERE key = 'uploaderAutoUpdate'").first().catch(() => null) : null;
    const on = st ? JSON.parse(st.value) !== false : true;
    const installed = request.headers.get('x-uploader-version') || '';
    if (env.DB && installed) await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind('uploaderSeen', JSON.stringify({ version: installed, at: new Date().toISOString() })).run().catch(() => {});
    if (!on) return json({ version: installed || version, autoUpdate: false });
    if (new URL(request.url).searchParams.get('script') !== '1') return json({ version, autoUpdate: true });
    const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(script)))].map((b) => b.toString(16).padStart(2, '0')).join('');
    return new Response(script, { headers: { 'content-type': 'text/plain; charset=utf-8', 'x-version': version, 'x-sha256': sha, 'cache-control': 'no-store' } });
  }
  // the till tables (open / closed orders, shifts) from the POS uploader v3: checked for deleted orders
  if (path === '/api/till-audit' && request.method === 'PUT') {
    if (!env.DATA || !env.DB) return json({ error: 'Storage is not configured on this deployment.' }, 503);
    if (!(await allowed(request, env))) return json({ error: 'Wrong upload key.' }, 401);
    const { handleTillUpload } = await import('./tillAudit.js');
    return handleTillUpload(request, env, ctx);
  }
  if (path === '/api/costs') return handleCosts(request, env);
  if (path === '/api/menu' && request.method === 'GET') {
    // live till prices + the best sellers shown as badges
    const r = await handleMenu(request, env);
    const d = await r.json().catch(() => ({ prices: {} }));
    try { d.best = (await siteMenu(env, await loadContent(env))).best; } catch { d.best = []; }
    return new Response(JSON.stringify(d), { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=300' } });
  }
  if (path === '/api/reviews' || path === '/api/reviews/config') return handleReviews(request, env);
  if (path === '/api/best-sellers') return handleBestSellers(request, env, passwordOk);
  if (path === '/api/content') return handleContent(request, env);
  // private download links (e.g. the POS uploader sent by email); they expire by themselves
  if (url.pathname.startsWith('/dl/') && request.method === 'GET') {
    const id = url.pathname.split('/')[2] || '';
    if (!/^[a-f0-9]{32}$/.test(id)) return new Response('Not found', { status: 404 });
    const { value, metadata } = await env.DATA.getWithMetadata('dl:' + id, { type: 'arrayBuffer' });
    if (!value) return new Response('This download link has expired. Ask for a new one.', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    return new Response(value, { headers: { 'content-type': metadata?.type || 'application/octet-stream', 'content-disposition': `attachment; filename="${metadata?.name || 'download'}"`, 'cache-control': 'no-store' } });
  }
  // TEMPORARY (removed after use): save an AI provider key in the AI settings and test it (upload password)
  if (path === '/api/tmp-ai-key' && request.method === 'POST') {
    if (!(await allowed(request, env))) return json({ error: 'Wrong password.' }, 401);
    const b = await request.json();
    if (b.list) {
      const m = await (await fetch('https://openrouter.ai/api/v1/models')).json();
      return json({ free: (m.data || []).filter((x) => /:free$/.test(x.id) && (x.architecture?.input_modalities || []).includes('image')).map((x) => ({ id: x.id, ctx: x.context_length })) });
    }
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'aiProviders'").first();
    const cfg = row ? JSON.parse(row.value) : { order: [], keys: {} };
    cfg.keys = { ...(cfg.keys || {}), openrouter: { key: String(b.key || '').trim(), model: String(b.model || 'meta-llama/llama-4-scout:free') } };
    cfg.order = [...new Set([...(cfg.order || []), 'openrouter'])];
    await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind('aiProviders', JSON.stringify(cfg)).run();
    const r = await fetch('https://openrouter.ai/api/v1/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${cfg.keys.openrouter.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: cfg.keys.openrouter.model, messages: [{ role: 'user', content: 'Translate to English, one word: süt' }], max_tokens: 10 }) });
    const t = await r.text();
    return json({ saved: true, order: cfg.order, providers: Object.keys(cfg.keys), test: r.status, answer: t.slice(0, 300) });
  }
  if (path === '/api/media' || (path.startsWith('/media/') && request.method === 'GET')) return handleMedia(request, env, path);
  if (path === '/api/auth' && request.method === 'POST') {
    return (await allowed(request, env))
      ? new Response(null, { status: 204 })
      : json({ error: 'Wrong password.' }, 401);
  }
  const head = path.split('/')[2];
  if (path.startsWith('/api/') && STAFF_ROUTES.includes(head)) return handleStaff(request, env, path, passwordOk);
  if (path.startsWith('/api/')) return json({ error: 'Not found' }, 404);

  // Pages and files
  if (url.pathname === APP) return Response.redirect(url.origin + APP + '/' + url.search, 301);
  // for search engines and AI assistants
  const text = (body, type) => new Response(body, { headers: { 'content-type': type + '; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
  if (url.pathname === '/robots.txt') return text(robotsTxt(), 'text/plain');
  if (url.pathname === '/sitemap.xml') return text(await sitemapXml(env), 'application/xml');
  if (url.pathname === '/llms.txt') return text(await llmsTxt(env, false), 'text/plain');
  if (url.pathname === '/llms-full.txt') return text(await llmsTxt(env, true), 'text/plain');
  // one address per language: / (English), /ar/, /tr/; old ?lang= links and /en/ move there for good
  if (request.method === 'GET' || request.method === 'HEAD') {
    const q = url.searchParams.get('lang');
    if ((url.pathname === '/' || url.pathname === '/index.html') && (q === 'ar' || q === 'tr' || q === 'en')) return Response.redirect(`${url.origin}${q === 'en' ? '/' : `/${q}/`}${url.hash}`, 301);
    if (/^\/en\/?$/.test(url.pathname)) return Response.redirect(url.origin + '/', 301);
    if (url.pathname === '/ar' || url.pathname === '/tr') return Response.redirect(url.origin + url.pathname + '/', 301);
    const lang = siteLang(url.pathname);
    if (lang) {
      const page = await env.ASSETS.fetch(new Request(url.origin + '/', { headers: { accept: 'text/html' } }));
      if (page.status === 200) return renderSite(page, env, lang);
      return page;
    }
  }
  // The website and the table page get the owner's edited content put into the page.
  if (request.method === 'GET' && ['/t/', '/t/index.html'].includes(url.pathname)) {
    const plain = new Request(url.toString(), { headers: { accept: 'text/html' } }); // no If-None-Match: always the full page
    const page = await env.ASSETS.fetch(plain);
    if (page.status === 200) {
      const out = await withContent(page, env);
      const r = new Response(out.body, out);
      r.headers.delete('etag');
      r.headers.set('cache-control', 'no-cache');
      return r;
    }
    return page;
  }
  const res = await env.ASSETS.fetch(request);
  if (res.status !== 404) return withCache(url.pathname, res);
  const accept = request.headers.get('accept') || '';
  if (url.pathname.startsWith(APP + '/')) {
    // the management app is a single-page app: unknown paths load its index page
    if (!/\.[a-z0-9]+$/i.test(url.pathname) || accept.includes('text/html')) {
      return env.ASSETS.fetch(new Request(url.origin + APP + '/', request));
    }
    return res;
  }
  const page = await env.ASSETS.fetch(new Request(url.origin + '/404.html'));
  return new Response(page.body, { status: 404, headers: page.headers });
}
