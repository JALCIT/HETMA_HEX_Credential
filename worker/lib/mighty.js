// Everything that talks to Mighty: sign-in (OAuth 2.0 + PKCE, confidential client,
// backend-for-frontend), membership tier and the HEx Credential badge.
// Mighty tokens never reach the browser: this Worker exchanges the code, reads
// `me`, revokes the tokens straight away and starts its own session.
import { now, uuid, randomToken, sha256, readCookie, cookie, redirect } from './util.js';
import { audit, auditStmt } from './audit.js';
import { createSession, endSession, isSecure } from './session.js';
import { recompute } from './credential.js';
import { rateLimited } from './ratelimit.js';

export function loadConfig(env) {
  const issuer = String(env.MIGHTY_ISSUER || 'https://community.hetma.org').replace(/\/+$/, '');
  const appUrl = String(env.APP_URL || '').replace(/\/+$/, '');
  return {
    appUrl,
    issuer,
    authorizeUrl: env.MIGHTY_AUTHORIZE_URL || `${issuer}/oauth/authorize`,
    tokenUrl: env.MIGHTY_TOKEN_URL || `${issuer}/oauth/token`,
    revokeUrl: env.MIGHTY_REVOKE_URL || `${issuer}/oauth/revoke`,
    joinUrl: env.MIGHTY_JOIN_URL || `${issuer}/users/onboarding/plans?auto_join=true`,
    apiBase: String(env.MIGHTY_API_BASE || 'https://api.mn.co').replace(/\/+$/, ''),
    network: String(env.MIGHTY_NETWORK || '').trim(),
    clientId: String(env.MIGHTY_CLIENT_ID || '').trim(),
    clientSecret: String(env.MIGHTY_CLIENT_SECRET || '').trim(),
    adminKey: String(env.MIGHTY_ADMIN_API_KEY || '').trim(),
    badgeId: String(env.MIGHTY_BADGE_ID || '').trim(),
    planGeneral: String(env.MIGHTY_PLAN_GENERAL || '1736546'),
    planHigherEd: String(env.MIGHTY_PLAN_HIGHER_ED || '1819684'),
    callbackUrl: `${appUrl}/auth/callback`,
    bootstrapId: String(env.BOOTSTRAP_MIGHTY_ID || '').trim(),
  };
}

const UA = 'hex-credential/2.0 (+https://hex.hetma.org)';
const TX_TTL_MS = 15 * 60 * 1000; // old rows are cleared by the hourly job
// One cookie per sign-in attempt, so two tabs signing in at once don't collide.
const txCookieName = state => `hex_tx_${String(state).replace(/[^A-Za-z0-9]/g, '').slice(0, 16)}`;

// ---------------------------------------------------------------- Admin REST API
async function mightyAdmin(cfg, method, path, body) {
  const res = await fetch(`${cfg.apiBase}/admin/v1/networks/${encodeURIComponent(cfg.network)}${path}`, {
    method,
    headers: { Authorization: `Bearer ${cfg.adminKey}`, Accept: 'application/json', 'User-Agent': UA, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  if (res.status !== 204) { try { data = await res.json(); } catch { data = null; } }
  return { status: res.status, ok: res.ok, data };
}
const itemsOf = data => (Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : Array.isArray(data?.data) ? data.data : []);

export async function lookupTier(cfg, mightyId) {
  if (!cfg.adminKey || !cfg.network) return { tier: null, reason: 'not_configured' };
  const r = await mightyAdmin(cfg, 'GET', `/members/${mightyId}/plans?per_page=100`);
  if (!r.ok) return { tier: null, reason: `plans_http_${r.status}` };
  const ids = itemsOf(r.data).map(p => String(p.id));
  return { tier: ids.includes(cfg.planHigherEd) ? 'higher_ed' : ids.includes(cfg.planGeneral) ? 'general' : 'none', planIds: ids };
}

/**
 * Makes Mighty's badge match the credential. Reads Mighty first, so it's safe to
 * retry and safe if someone changed the badge by hand. Never throws.
 */
export async function syncBadge(env, userId, { force = false } = {}) {
  const cfg = loadConfig(env);
  const db = env.DB;
  const row = await db.prepare(`select c.badge_desired, c.badge_awarded, c.badge_error, c.badge_synced_at, u.mighty_member_id
                                  from credentials c join users u on u.id = c.user_id where c.user_id = ?`).bind(userId).first();
  if (!row) return { ok: true, skipped: 'no_credential' };
  if (!cfg.adminKey || !cfg.network || !cfg.badgeId) return { ok: true, skipped: 'not_configured' };
  const desired = Boolean(row.badge_desired);
  if (!force && desired === Boolean(row.badge_awarded) && !row.badge_error && row.badge_synced_at
      && Date.now() - Date.parse(row.badge_synced_at) < 60_000) return { ok: true, action: null, recent: true };
  const mid = row.mighty_member_id;
  const failed = async message => {
    await db.batch([
      db.prepare('update credentials set badge_error = ?, badge_synced_at = ? where user_id = ?').bind(message.slice(0, 500), now(), userId),
      auditStmt(db, { action: 'badge_sync_failed', targetUser: userId, targetType: 'system', targetId: userId, details: { message: message.slice(0, 200) } }),
    ]);
    return { ok: false, error: 'badge_sync_failed', message };
  };
  try {
    const list = await mightyAdmin(cfg, 'GET', `/members/${mid}/badges?per_page=100`);
    if (!list.ok) return failed(`Mighty badge list returned HTTP ${list.status}`);
    const has = itemsOf(list.data).some(b => String(b.id) === cfg.badgeId || String(b.badge_id) === cfg.badgeId);
    let action = null;
    if (desired && !has) {
      const r = await mightyAdmin(cfg, 'POST', `/members/${mid}/badges`, { badge_id: Number(cfg.badgeId) });
      if (!r.ok) return failed(`Mighty add badge returned HTTP ${r.status}`);
      action = 'badge_added';
    } else if (!desired && has) {
      const r = await mightyAdmin(cfg, 'DELETE', `/members/${mid}/badges/${cfg.badgeId}/`);
      if (!r.ok && r.status !== 404) return failed(`Mighty remove badge returned HTTP ${r.status}`);
      action = 'badge_removed';
    }
    // Record the result only if the credential didn't change while we talked to
    // Mighty; otherwise flag it so the hourly job checks Mighty again.
    const stmts = [
      db.prepare('update credentials set badge_awarded = ?1, badge_error = null, badge_synced_at = ?2 where user_id = ?3 and badge_desired = ?1').bind(desired ? 1 : 0, now(), userId),
      db.prepare('update credentials set badge_error = ?, badge_synced_at = ? where user_id = ? and badge_desired <> ?').bind('Credential changed during badge sync; re-checking.', now(), userId, desired ? 1 : 0),
    ];
    if (action) stmts.push(auditStmt(db, { action, targetUser: userId, targetType: 'system', targetId: userId, details: { mighty_member_id: mid } }));
    await db.batch(stmts);
    return { ok: true, action, badge_awarded: desired };
  } catch (e) {
    return failed(`Couldn't reach Mighty: ${e.message}`);
  }
}

/** Syncs badges for up to `max` members whose badge doesn't match (the rest wait for the next run). */
export async function syncPendingBadges(env, max = 8) {
  const rows = (await env.DB.prepare(`select user_id from credentials
     where badge_desired <> badge_awarded or badge_error is not null order by updated_at limit ?`).bind(max).all()).results;
  let failedCount = 0;
  for (const r of rows) { const s = await syncBadge(env, r.user_id, { force: true }); if (!s.ok) failedCount++; }
  return { synced: rows.length, failed: failedCount };
}

// ---------------------------------------------------------------- sign-in routes
const toApp = (cfg, route, headers) => {
  if (route.includes('error=')) console.log(`auth: sign-in ended with ${route}`);
  return redirect(`${cfg.appUrl}/#${route}`, headers);
};

/** GET /auth/start?mode=signin|join */
export async function startSignIn(req, env) {
  const cfg = loadConfig(env);
  if (!cfg.appUrl || !cfg.clientId || !cfg.clientSecret || !cfg.network) return new Response('Mighty sign-in is not configured yet.', { status: 503 });
  const mode = new URL(req.url).searchParams.get('mode') === 'join' ? 'join' : 'signin';
  // Per network address, so no one can use up sign-in for everybody else.
  const ip = req.headers.get('cf-connecting-ip') || 'local';
  if (await rateLimited(env, `ip:${ip}`, 'signin', Number(env.SIGNIN_LIMIT) || 30, 10 * 60 * 1000)) return toApp(cfg, '/signin?error=busy');
  const state = randomToken(32), verifier = randomToken(48), nonce = randomToken(32);
  await env.DB.prepare('insert into oauth_transactions (state, nonce_hash, code_verifier, mode, created_at) values (?, ?, ?, ?, ?)')
    .bind(state, await sha256(nonce), verifier, mode, now()).run();
  const authorize = new URL(cfg.authorizeUrl);
  authorize.search = new URLSearchParams({
    response_type: 'code', client_id: cfg.clientId, redirect_uri: cfg.callbackUrl, scope: 'read:userinfo',
    state, code_challenge: await sha256(verifier), code_challenge_method: 'S256',
  }).toString();
  let target = authorize.toString();
  if (mode === 'join') { const join = new URL(cfg.joinUrl); join.searchParams.set('from', target); target = join.toString(); }
  const h = new Headers();
  h.append('Set-Cookie', cookie(txCookieName(state), nonce, { maxAge: TX_TTL_MS / 1000, secure: isSecure(env), path: '/auth' }));
  return redirect(target, h);
}

/** GET /auth/callback — Mighty sends the browser back here. */
export async function finishSignIn(req, env, ctx) {
  const cfg = loadConfig(env);
  const p = new URL(req.url).searchParams;
  const h = new Headers();
  h.append('Set-Cookie', cookie(txCookieName(p.get('state') || ''), '', { maxAge: 0, secure: isSecure(env), path: '/auth' }));
  if (p.get('error')) {
    console.log(`auth: Mighty returned error=${String(p.get('error')).slice(0, 60)} ${String(p.get('error_description') || '').slice(0, 200)}`);
    return toApp(cfg, `/signin?error=${p.get('error') === 'access_denied' ? 'denied' : 'mighty_error'}`, h);
  }
  const code = p.get('code'), state = p.get('state'), iss = p.get('iss');
  if (!code || !state) return toApp(cfg, '/signin?error=invalid_request', h);
  // RFC 9207: the response must come from our community's authorization server.
  if (iss !== cfg.issuer) return toApp(cfg, '/signin?error=wrong_issuer', h);
  // One use only: claim and delete the transaction in one statement.
  const tx = await env.DB.prepare('delete from oauth_transactions where state = ? returning *').bind(state).first();
  if (!tx || Date.now() - Date.parse(tx.created_at) > TX_TTL_MS) return toApp(cfg, '/signin?error=expired', h);
  // The browser that started sign-in holds the nonce: a callback link replayed into
  // another browser (login CSRF) has no cookie and is refused.
  const nonce = readCookie(req, txCookieName(state));
  if (!nonce || (await sha256(nonce)) !== tx.nonce_hash) return toApp(cfg, '/signin?error=session_mismatch', h);

  let tokens;
  try {
    const res = await fetch(cfg.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': UA },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: cfg.callbackUrl, client_id: cfg.clientId, client_secret: cfg.clientSecret, code_verifier: tx.code_verifier }),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 300); // Mighty's error text; never contains our secret
      console.log(`auth: token exchange failed: HTTP ${res.status} ${detail}`);
      await audit(env.DB, { action: 'signin_token_exchange_failed', targetType: 'system', details: { status: res.status, detail: detail.slice(0, 200) } });
      return toApp(cfg, '/signin?error=token_exchange', h);
    }
    tokens = await res.json();
  } catch (e) { console.log(`auth: token exchange error: ${e.message}`); return toApp(cfg, '/signin?error=unavailable', h); }

  // Who signed in? `id` is a Relay global ID; `resourceId` is the member ID the Admin API uses.
  let me = null;
  try {
    const res = await fetch(`${cfg.apiBase}/networks/${encodeURIComponent(cfg.network)}/graphql`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokens.access_token}`, 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': UA },
      body: JSON.stringify({ query: 'query { me { resourceId name } }' }),
    });
    const out = await res.json().catch(() => null);
    me = out?.data?.me || null;
    if (!me) console.log(`auth: me query failed: HTTP ${res.status} ${JSON.stringify(out?.errors || out || '').slice(0, 300)}`);
  } catch (e) { console.log(`auth: me query error: ${e.message}`); }
  // We only needed the identity: hand the tokens straight back to Mighty.
  await Promise.allSettled([tokens.access_token, tokens.refresh_token].filter(Boolean).map(token =>
    fetch(cfg.revokeUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA },
      body: new URLSearchParams({ token, client_id: cfg.clientId, client_secret: cfg.clientSecret }) })));
  const mightyId = me && /^[1-9][0-9]{0,17}$/.test(String(me.resourceId)) ? String(me.resourceId) : null;
  if (!mightyId) return toApp(cfg, '/signin?error=no_identity', h);
  const name = String(me.name || '').trim().slice(0, 120);

  // Find or create the account — keyed by Mighty member ID only, never by email.
  const db = env.DB;
  const t = now();
  let user = await db.prepare('select id from users where mighty_member_id = ?').bind(mightyId).first();
  let isNew = false;
  if (!user) {
    const id = uuid();
    await db.batch([
      db.prepare('insert or ignore into users (id, mighty_member_id, full_name, created_at, updated_at) values (?, ?, ?, ?, ?)').bind(id, mightyId, name, t, t),
      db.prepare('insert or ignore into credentials (user_id, updated_at) select id, ? from users where mighty_member_id = ?').bind(t, mightyId),
    ]);
    user = await db.prepare('select id from users where mighty_member_id = ?').bind(mightyId).first();
    isNew = user.id === id;
    if (isNew) await audit(db, { action: 'account_created', targetUser: id, targetType: 'system', targetId: id, details: { mighty_member_id: mightyId } });
  }
  // First super admin: the member named in BOOTSTRAP_MIGHTY_ID, only while there is none.
  if (cfg.bootstrapId && cfg.bootstrapId === mightyId) {
    const r = await db.prepare(`insert into staff_roles (user_id, role, granted_at)
                                select ?, 'super_admin', ? where not exists (select 1 from staff_roles where role = 'super_admin')
                                on conflict (user_id) do update set role = 'super_admin'`).bind(user.id, t).run();
    if (r.meta.changes) await audit(db, { action: 'bootstrap_super_admin', targetUser: user.id, targetType: 'profile', targetId: user.id });
  }
  const sets = ['full_name = ?', 'last_sign_in_at = ?', 'updated_at = ?'];
  const vals = [name, t, t];
  try {
    const tier = await lookupTier(cfg, mightyId);
    if (tier.tier) { sets.push('membership_tier = ?', 'tier_checked_at = ?'); vals.push(tier.tier, t); }
    if (tier.tier === 'none') console.log(`auth: no General/Higher Ed plan for member; plan IDs returned: ${(tier.planIds || []).join(',') || '(none)'}`);
    else if (!tier.tier && tier.reason !== 'not_configured') await audit(db, { action: 'tier_lookup_failed', targetUser: user.id, targetType: 'system', details: { reason: tier.reason } });
  } catch (e) { await audit(db, { action: 'tier_lookup_failed', targetUser: user.id, targetType: 'system', details: { reason: String(e.message).slice(0, 200) } }); }
  await db.prepare(`update users set ${sets.join(', ')} where id = ?`).bind(...vals, user.id).run();

  // Fresh session (never reuse one that existed before sign-in).
  await endSession(env, req);
  h.append('Set-Cookie', await createSession(env, user.id));
  // Badge catch-up runs after the response so sign-in stays quick.
  ctx.waitUntil((async () => { await recompute(env, user.id); await syncBadge(env, user.id); })().catch(e => console.log(`auth: badge catch-up failed: ${e.message}`)));
  return toApp(cfg, isNew && tx.mode === 'join' ? '/me?welcome=1' : '/me', h);
}
