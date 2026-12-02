// Sessions: an HttpOnly cookie with a random token; the database keeps only its hash.
import { now, randomToken, sha256, readCookie, cookie, bools } from './util.js';

const DAYS = 30;
const TOUCH_MS = 60 * 60 * 1000;

export const isSecure = env => String(env.APP_URL || '').startsWith('https://');
// __Host- cookies must be Secure, so plain-http local dev uses a normal name.
export const sessionCookieName = env => (isSecure(env) ? '__Host-hex_session' : 'hex_session');

export async function createSession(env, userId) {
  const token = randomToken(32);
  const t = now();
  const expires = new Date(Date.now() + DAYS * 864e5).toISOString();
  await env.DB.prepare('insert into sessions (token_hash, user_id, created_at, expires_at, last_seen_at) values (?, ?, ?, ?, ?)')
    .bind(await sha256(token), userId, t, expires, t).run();
  return cookie(sessionCookieName(env), token, { maxAge: DAYS * 86400, secure: isSecure(env) });
}

export const clearSessionCookie = env => cookie(sessionCookieName(env), '', { maxAge: 0, secure: isSecure(env) });

export async function endSession(env, req) {
  const token = readCookie(req, sessionCookieName(env));
  if (token) await env.DB.prepare('delete from sessions where token_hash = ?').bind(await sha256(token)).run();
}

/** The signed-in user (with staff role) or null. */
export async function currentUser(env, req) {
  const token = readCookie(req, sessionCookieName(env));
  if (!token || token.length > 100) return null;
  const hash = await sha256(token);
  const row = await env.DB.prepare(`
    select u.id, u.mighty_member_id, u.full_name, u.membership_tier, u.upload_blocked, sr.role, s.expires_at, s.last_seen_at
      from sessions s join users u on u.id = s.user_id left join staff_roles sr on sr.user_id = u.id
     where s.token_hash = ?`).bind(hash).first();
  if (!row) return null;
  if (row.expires_at < now()) { await env.DB.prepare('delete from sessions where token_hash = ?').bind(hash).run(); return null; }
  if (Date.now() - Date.parse(row.last_seen_at) > TOUCH_MS) {
    await env.DB.prepare('update sessions set last_seen_at = ? where token_hash = ?').bind(now(), hash).run();
  }
  const { expires_at, last_seen_at, role, ...user } = row;
  return { ...bools(user, ['upload_blocked']), role: role || null };
}
