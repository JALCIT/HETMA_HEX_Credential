// Local testing only. Answers 404 unless TEST_HOOKS = "on" (set only in the local
// .dev.vars, never in wrangler.jsonc or on Cloudflare) AND the site's own address is
// the local one. Lets tests inspect and arrange the local database and file store.
import { json, notFound, readJson } from '../lib/util.js';

export async function testHook(req, env) {
  const local = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(String(env.APP_URL || ''));
  // The custom header can't be sent by an ordinary web page without a CORS preflight,
  // which this never answers, so other sites can't reach a developer's local stack.
  if (env.TEST_HOOKS !== 'on' || !local || req.method !== 'POST' || req.headers.get('x-test-hook') !== '1') return notFound();
  const path = new URL(req.url).pathname;
  if (path === '/__test/sql') {
    const { sql, params = [] } = await readJson(req);
    const r = await env.DB.prepare(sql).bind(...params).all();
    return json({ rows: r.results, changes: r.meta.changes });
  }
  if (path === '/__test/file') {
    const key = new URL(req.url).searchParams.get('key');
    await env.FILES.put(key, req.body, { httpMetadata: { contentType: req.headers.get('content-type') || 'application/pdf' } });
    return json({ ok: true });
  }
  if (path === '/__test/cron') {
    const mod = await import('../index.js');
    await mod.default.scheduled({}, env, { waitUntil() {} });
    return json({ ok: true });
  }
  return notFound();
}
