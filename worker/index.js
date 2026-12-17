// HEx Credential Worker: serves the site (static assets) and its API on one origin.
//   /auth/start, /auth/callback   Mighty sign-in (see lib/mighty.js)
//   /api/...                      JSON API (member, public, admin)
// The scheduled job (every 15 minutes) re-checks credentials (expired uploads and AVIXA proof), catches up Mighty badges
// and clears old sign-in records.
import { json, fail, unauthorized, forbidden, notFound } from './lib/util.js';
import { currentUser, endSession, clearSessionCookie } from './lib/session.js';
import { startSignIn, finishSignIn, syncPendingBadges } from './lib/mighty.js';
import { recompute } from './lib/credential.js';
import * as member from './routes/member.js';
import * as pub from './routes/public.js';
import * as admin from './routes/admin.js';
import { testHook } from './routes/testhooks.js';

// [method, pattern, handler, access]   access: public | user | staff
const ROUTES = [
  ['GET', '/api/session', member.session, 'user'],
  ['GET', '/api/me', member.me, 'user'],
  ['GET', '/api/directory', member.directory, 'user'],
  ['PUT', '/api/uploads', member.upload, 'user'],
  ['GET', '/api/files/:id', member.file, 'user'],
  ['POST', '/api/suggestions', member.suggestCourse, 'user'],
  ['DELETE', '/api/suggestions/:id', member.withdrawSuggestion, 'user'],
  ['GET', '/api/public/credentials/:slug', pub.publicCredential, 'public'],
  ['GET', '/api/admin/uploads', admin.listUploads, 'staff'],
  ['GET', '/api/admin/uploads/random', admin.randomUpload, 'staff'],
  ['POST', '/api/admin/uploads/:id/verify', admin.verifyUpload, 'staff'],
  ['POST', '/api/admin/uploads/:id/revoke', admin.revokeUpload, 'staff'],
  ['POST', '/api/admin/uploads/:id/restore', admin.restoreUpload, 'staff'],
  ['GET', '/api/admin/members', admin.listMembers, 'staff'],
  ['POST', '/api/admin/members/:id/block', admin.setUploadBlock, 'staff'],
  ['POST', '/api/admin/members/:id/sync-badge', admin.retryBadge, 'staff'],
  ['POST', '/api/admin/members/:id/role', admin.setRole, 'staff'],
  ['GET', '/api/admin/program', admin.getProgram, 'staff'],
  ['PUT', '/api/admin/credential-types/:id', admin.updateType, 'staff'],
  ['PUT', '/api/admin/credential-types/:id/courses/:courseId', admin.setCourseRole, 'staff'],
  ['PUT', '/api/admin/credential-types/:id/courses/:courseId/alternatives', admin.setAlternatives, 'staff'],
  ['POST', '/api/admin/courses', admin.createCourse, 'staff'],
  ['PUT', '/api/admin/courses/:id', admin.updateCourse, 'staff'],
  ['DELETE', '/api/admin/courses/:id', admin.deleteCourse, 'staff'],
  ['PUT', '/api/admin/courses/:id/coverage', admin.setCoverage, 'staff'],
  ['PUT', '/api/admin/designations/:id', admin.updateDesignation, 'staff'],
  ['POST', '/api/admin/providers', admin.createProvider, 'staff'],
  ['PUT', '/api/admin/providers/:id', admin.updateProvider, 'staff'],
  ['DELETE', '/api/admin/providers/:id', admin.deleteProvider, 'staff'],
  ['GET', '/api/admin/audit', admin.listAudit, 'staff'],
  ['GET', '/api/admin/suggestions', admin.listSuggestions, 'staff'],
  ['POST', '/api/admin/suggestions/:id/review', admin.reviewSuggestion, 'staff'],
  ['DELETE', '/api/admin/suggestions/:id', admin.deleteSuggestion, 'staff'],
].map(([method, pattern, handler, access]) => {
  const keys = [];
  const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
  return { method, re, keys, handler, access };
});

function match(method, path) {
  let pathMatched = false;
  for (const r of ROUTES) {
    const m = r.re.exec(path);
    if (!m) continue;
    pathMatched = true;
    if (r.method === method) return { route: r, params: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])) };
  }
  return pathMatched ? { methodNotAllowed: true } : null;
}

// Changes must come from this site's own pages (on top of SameSite cookies).
function sameOrigin(req, env) {
  const origin = req.headers.get('origin');
  if (!origin) return false;
  let app = null;
  try { app = new URL(env.APP_URL).origin; } catch { app = null; }
  return origin === new URL(req.url).origin || origin === app;
}

async function handleApi(req, env, ctx) {
  const url = new URL(req.url);
  if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req, env)) return forbidden('Request refused.');
  if (url.pathname === '/api/signout' && req.method === 'POST') {
    await endSession(env, req);
    return json({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie(env) });
  }
  const found = match(req.method, url.pathname);
  if (!found) return notFound();
  if (found.methodNotAllowed) return fail('method_not_allowed', 'Method not allowed.', 405);
  const { route, params } = found;
  const user = route.access === 'public' ? null : await currentUser(env, req);
  if (route.access !== 'public' && !user) return unauthorized();
  if (route.access === 'staff' && !user.role) return forbidden();
  return route.handler(req, env, ctx, user, params);
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    try {
      if (url.pathname === '/auth/start' && req.method === 'GET') return await startSignIn(req, env);
      if (url.pathname === '/auth/callback' && req.method === 'GET') return await finishSignIn(req, env, ctx);
      if (url.pathname.startsWith('/__test/')) return await testHook(req, env);
      if (url.pathname.startsWith('/api/')) return await handleApi(req, env, ctx);
      return env.ASSETS.fetch(req);
    } catch (e) {
      console.log(`error: ${req.method} ${url.pathname}: ${e?.stack || e}`);
      return fail('server_error', 'Something went wrong. Please try again.', 500);
    }
  },

  async scheduled(event, env, ctx) {
    const cutoff = iso => new Date(Date.now() - iso).toISOString();
    await env.DB.batch([
      env.DB.prepare('delete from oauth_transactions where created_at < ?').bind(cutoff(15 * 60 * 1000)),
      env.DB.prepare('delete from sessions where expires_at < ?').bind(new Date().toISOString()),
      env.DB.prepare('delete from rate_limit_hits where at < ?').bind(cutoff(864e5)),
    ]);
    const r = await recompute(env);
    const s = await syncPendingBadges(env, 10, 30); // stops at ~30 queries, leaving room under D1's 50 per run
    console.log(`scheduled: ${r.earned.length} earned, ${r.ended.length} ended, ${s.synced} badges synced (${s.failed} failed)`);
  },
};
