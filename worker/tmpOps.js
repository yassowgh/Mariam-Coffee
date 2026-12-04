// TEMPORARY (removed after use): read the unclear Drive documents again with Gemini first.
import { runDriveImport, listPublic, publicDoc } from './driveInvoices.js';
import { aiChat } from './ai.js';
import { INVOICE_PROMPT } from './invoices.js';
export async function tmpOps(request, env) {
  const db = env.DB;
  const b = await request.json().catch(() => ({}));
  const get = async (k) => { const r = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(k).first(); return r ? JSON.parse(r.value) : null; };
  const put = (k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(k, JSON.stringify(v)).run();
  const ai = (await get('aiProviders')) || { order: [], keys: {} };
  const info = () => ({ order: ai.order, keys: Object.fromEntries(Object.entries(ai.keys || {}).map(([k, v]) => [k, { end: v.key?.slice(-4), model: v.model || '' }])) });
  if (b.action === 'status') {
    const files = (await db.prepare("SELECT file_id, name, status, tries, detail, total, supplier FROM drive_files WHERE status IN ('unclear','error','no_cost') ORDER BY name").all()).results;
    return { ai: info(), usage: await get('aiUsage:' + new Date().toISOString().slice(0, 10)), files };
  }
  if (b.action === 'savekey') {
    // the Gemini key from the owner: after the free providers
    ai.keys = { ...(ai.keys || {}), gemini: { key: String(b.key).trim(), model: '' } };
    ai.order = [...(ai.order || []).filter((x) => x !== 'gemini'), 'gemini'];
    await put('aiProviders', ai);
    return { ai: info() };
  }
  if (b.action === 'reset') {
    const r = await db.prepare("UPDATE drive_files SET status = 'error', tries = 0, emailed = 1 WHERE status IN ('unclear', 'error')").run();
    for (const n of b.names || []) await db.prepare("UPDATE drive_files SET status = 'error', tries = 0, parsed = NULL, modified = NULL WHERE name = ?").bind(n).run();
    return { reset: r.meta.changes };
  }
  if (b.action === 'probe') {
    const uk = 'aiUsage:' + new Date().toISOString().slice(0, 10), u = (await get(uk)) || {};
    if (u.gemini) { delete u.gemini.exhausted; await put(uk, u); }
    const f = (await listPublic('1wVsy8Ths_VXVUqTahTqINYhIlJWqeQ9Y')).find((x) => x.name === b.name);
    const d = await publicDoc(env, f);
    try {
      const r = await aiChat({ ...env, AI: undefined, ANTHROPIC_API_KEY: undefined }, db, { system: INVOICE_PROMPT, text: 'Read this invoice. Answer with the JSON only.', images: d.images || [], maxTokens: 4000 });
      return { by: r.by, tried: r.tried, out: String(r.out).slice(0, 3000) };
    } catch (e) { return { error: e.message, tried: e.tried }; }
  }
  if (b.action === 'run') {
    // Gemini first for this run only: no Workers AI / other providers ahead of it
    const uk = 'aiUsage:' + new Date().toISOString().slice(0, 10), u = (await get(uk)) || {};
    if (u.gemini) { delete u.gemini.exhausted; await put(uk, u); }
    const saved = { ...ai };
    await put('aiProviders', { ...ai, order: ['gemini', ...ai.order.filter((x) => x !== 'gemini')] });
    try {
      const r = await runDriveImport({ ...env, AI: undefined, ANTHROPIC_API_KEY: undefined });
      return { run: r };
    } finally { await put('aiProviders', saved); }
  }
  return { ai: info() };
}
