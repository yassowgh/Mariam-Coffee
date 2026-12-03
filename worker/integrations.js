// Receiving point for other systems (first: MAPOS, which will run alongside the ASEAL till).
// Until their API documentation is known, everything they send is stored as it came, so the format can be read and
// the data mapped into the reports, inventory and loyalty. Nothing is changed in the sales or the costs yet.
//
//   POST /api/integrations/<source>      the system sends data; key in the header  x-api-key  (or ?key=)
//   GET  /api/integration-keys           (owner) list of sources and the last messages
//   POST /api/integration-keys/<source>  (owner) make a new key (shown once)

import { sha256Hex, newToken } from './auth.js';

export const INTEGRATION_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS integration_inbox (id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, received_at TEXT NOT NULL,
    method TEXT, path TEXT, content_type TEXT, bytes INTEGER, body TEXT, kv_key TEXT, ip TEXT)`,
  `CREATE INDEX IF NOT EXISTS integration_inbox_s ON integration_inbox(source, id)`,
];
export const INTEGRATION_ROUTES = ['integration-keys'];
const SOURCES = ['mapos'];
const MAX = 5 * 1024 * 1024;

export async function handleIntegrationInbound(request, env, source, rest) {
  if (!SOURCES.includes(source)) return Response.json({ error: 'Unknown source.' }, { status: 404 });
  const db = env.DB;
  await db.batch(INTEGRATION_SCHEMA.map((q) => db.prepare(q)));
  const url = new URL(request.url);
  const key = request.headers.get('x-api-key') || (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '') || url.searchParams.get('key') || '';
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind('integrationKey:' + source).first();
  const saved = row ? JSON.parse(row.value) : null;
  if (!saved?.hash || !key || (await sha256Hex(key)) !== saved.hash) return Response.json({ error: 'Wrong or missing API key.' }, { status: 401 });
  const buf = request.method === 'GET' || request.method === 'HEAD' ? new ArrayBuffer(0) : await request.arrayBuffer();
  if (buf.byteLength > MAX) return Response.json({ error: 'Too large (5 MB at most per message).' }, { status: 413 });
  const type = request.headers.get('content-type') || '';
  const now = new Date().toISOString();
  const isText = /json|text|xml|form/.test(type) || !type;
  const text = isText ? new TextDecoder().decode(buf) : null;
  let kvKey = null;
  if (!isText || buf.byteLength > 200000) { kvKey = `inbox:${source}:${now}:${newToken().slice(0, 8)}`; await env.DATA.put(kvKey, buf, { expirationTtl: 90 * 86400 }); }
  const r = await db.prepare('INSERT INTO integration_inbox (source, received_at, method, path, content_type, bytes, body, kv_key, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(source, now, request.method, ('/' + rest + url.search.replace(/([?&])key=[^&]*/, '$1key=…')).slice(0, 300), type.slice(0, 100), buf.byteLength, kvKey ? null : text, kvKey, request.headers.get('cf-connecting-ip') || null).run();
  return Response.json({ ok: true, received: r.meta.last_row_id });
}

export async function handleIntegrationKeys({ sub, request, env, me, h }) {
  const db = env.DB;
  h.need(me, 'owner');
  await db.batch(INTEGRATION_SCHEMA.map((q) => db.prepare(q)));
  if (request.method === 'POST' && SOURCES.includes(sub)) {
    const key = `mc_${sub}_` + h.newToken().slice(0, 40);
    await h.setSetting(db, 'integrationKey:' + sub, { hash: await sha256Hex(key), createdAt: h.nowIso() });
    await h.audit(db, me, 'integration.key', sub);
    return h.json({ key, url: `https://mariamcoffeeshop.com/api/integrations/${sub}` });
  }
  if (request.method === 'GET') {
    const out = [];
    for (const s of SOURCES) {
      const k = await h.getSetting(db, 'integrationKey:' + s);
      const n = await db.prepare('SELECT COUNT(*) AS n, MAX(received_at) AS last FROM integration_inbox WHERE source = ?').bind(s).first();
      const recent = (await db.prepare('SELECT id, received_at, method, path, content_type, bytes, substr(body, 1, 1500) AS body, kv_key FROM integration_inbox WHERE source = ? ORDER BY id DESC LIMIT 10').bind(s).all()).results;
      out.push({ source: s, hasKey: !!k, createdAt: k?.createdAt || null, count: n.n, last: n.last, recent, url: `https://mariamcoffeeshop.com/api/integrations/${s}` });
    }
    return h.json({ sources: out, discovery: await h.getSetting(db, 'maposDiscovery') });
  }
  h.fail(405, 'Not allowed.');
}
