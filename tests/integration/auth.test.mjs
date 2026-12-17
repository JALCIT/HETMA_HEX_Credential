import { describe, it, expect } from 'vitest';
import { APP, MIGHTY, signIn, sql, member, freshMember, anon, Client } from './helpers.mjs';

const start = (mode = 'signin') => fetch(`${APP}/auth/start?mode=${mode}`, { redirect: 'manual' });
const hashOf = location => { const u = new URL(location); const [route, q = ''] = u.hash.slice(1).split('?'); return { origin: u.origin, route, params: new URLSearchParams(q) }; };
const txCookie = res => res.headers.getSetCookie().find(c => c.startsWith('hex_tx_'));
async function approve(startRes, mightyId, extra = {}) {
  const url = new URL(startRes.headers.get('location'));
  url.searchParams.set('member', String(mightyId));
  for (const [k, v] of Object.entries(extra)) url.searchParams.set(k, v);
  const res = await fetch(url, { redirect: 'manual' });
  return new URL(res.headers.get('location'));
}
const callback = (cb, cookie) => fetch(cb, { redirect: 'manual', headers: cookie ? { cookie: cookie.split(';')[0] } : {} });

describe('Sign in with Mighty', () => {
  it('starts a PKCE authorization request at the community with a short-lived, HttpOnly cookie', async () => {
    const res = await start();
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get('location'));
    expect(loc.origin).toBe(MIGHTY);
    expect(loc.pathname).toBe('/oauth/authorize');
    expect(loc.searchParams.get('code_challenge_method')).toBe('S256');
    expect(loc.searchParams.get('scope')).toBe('read:userinfo');
    expect(loc.searchParams.get('redirect_uri')).toBe(`${APP}/auth/callback`);
    expect(loc.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    const c = txCookie(res);
    expect(c).toMatch(/^hex_tx_[A-Za-z0-9]{16}=/);
    expect(c).toMatch(/HttpOnly/i);
    expect(c).toMatch(/SameSite=Lax/i);
    expect(c).toMatch(/Path=\/auth/);
  });

  it('creates one account per Mighty member, with name and tier from Mighty, and a session cookie', async () => {
    const mid = freshMember(true);
    const a = await signIn(mid);
    expect(hashOf(a.location)).toMatchObject({ origin: APP, route: '/me' });
    expect(a.cookie).toMatch(/^hex_session=[A-Za-z0-9_-]{40,}$/);
    const [u] = await sql('select id, mighty_member_id, full_name, membership_tier, tier_checked_at from users where mighty_member_id = ?', [String(mid)]);
    expect(u).toMatchObject({ mighty_member_id: String(mid), full_name: `Test Member ${mid}`, membership_tier: 'higher_ed' });
    expect(u.tier_checked_at).not.toBeNull();
    await signIn(mid);
    expect(await sql('select id from users where mighty_member_id = ?', [String(mid)])).toHaveLength(1);
    const s = await new Client(a.cookie).get('/api/session');
    expect(s.data).toMatchObject({ ok: true, user: { id: u.id, membership_tier: 'higher_ed' }, role: null });
  });

  it('sets the General tier for General-only members', async () => {
    const m = await member(freshMember(false));
    expect((await m.get('/api/session')).data.user.membership_tier).toBe('general');
  });

  it('stores only a hash of the session token, and signing out ends the session', async () => {
    const m = await member();
    const token = m.cookie.split('=')[1];
    expect(await sql('select 1 from sessions where token_hash = ?', [token])).toHaveLength(0);
    expect((await sql('select count(*) as n from sessions where user_id = ?', [m.id]))[0].n).toBe(1);
    const out = await m.post('/api/signout');
    expect(out.status).toBe(200);
    expect(out.headers.get('set-cookie')).toMatch(/hex_session=; .*Max-Age=0/);
    expect((await m.get('/api/session')).status).toBe(401);
  });

  it('rejects a callback without the browser cookie that started it (no login CSRF)', async () => {
    const res = await start();
    const app = await callback(await approve(res, freshMember()), null);
    expect(hashOf(app.headers.get('location')).params.get('error')).toBe('session_mismatch');
    expect(app.headers.getSetCookie().some(c => /^hex_session=[^;]+/.test(c) && !/^hex_session=;/.test(c))).toBe(false);
  });

  it('accepts each state only once', async () => {
    const res = await start();
    const cb = await approve(res, freshMember());
    expect(hashOf((await callback(cb, txCookie(res))).headers.get('location')).route).toBe('/me');
    const again = await callback(cb, txCookie(res));
    expect(hashOf(again.headers.get('location')).params.get('error')).toBe('expired');
  });

  it('rejects a response from a different issuer', async () => {
    const res = await start();
    const cb = await approve(res, freshMember());
    cb.searchParams.set('iss', 'https://evil.example');
    expect(hashOf((await callback(cb, txCookie(res))).headers.get('location')).params.get('error')).toBe('wrong_issuer');
  });

  it('reports a cancelled sign-in', async () => {
    const res = await start();
    const app = await callback(await approve(res, freshMember(), { deny: '1', member: '' }), txCookie(res));
    expect(hashOf(app.headers.get('location')).params.get('error')).toBe('denied');
  });

  it('join sends new people to the community join page, then welcomes them', async () => {
    const res = await start('join');
    const loc = new URL(res.headers.get('location'));
    expect(loc.pathname).toBe('/users/onboarding/plans');
    expect(new URL(loc.searchParams.get('from')).pathname).toBe('/oauth/authorize');
    const s = await signIn(freshMember(), { mode: 'join' });
    expect(hashOf(s.location)).toMatchObject({ route: '/me' });
    expect(hashOf(s.location).params.get('welcome')).toBe('1');
  });

  it('only the configured member becomes the first super admin', async () => {
    const m = await member();
    expect((await m.get('/api/session')).data.role).toBeNull();
    const alex = await member(1004); // BOOTSTRAP_MIGHTY_ID in the local .dev.vars
    expect((await alex.get('/api/session')).data.role).toBe('super_admin');
  });
});

describe('API protection', () => {
  it('requires a session', async () => {
    for (const path of ['/api/session', '/api/me', '/api/admin/uploads']) expect((await anon().get(path)).status).toBe(401);
  });

  it('refuses changes that don’t come from this site’s own pages', async () => {
    const m = await member();
    const cross = await m.req('POST', '/api/signout', {}, { origin: 'https://evil.example' });
    expect(cross.status).toBe(403);
    const none = await fetch(`${APP}/api/signout`, { method: 'POST', headers: { cookie: m.cookie } });
    expect(none.status).toBe(403);
    expect((await m.get('/api/session')).status).toBe(200); // still signed in
  });

  it('members cannot use admin routes', async () => {
    const m = await member();
    for (const [method, path] of [['GET', '/api/admin/uploads'], ['GET', '/api/admin/members'], ['GET', '/api/admin/audit'],
      ['POST', `/api/admin/uploads/${crypto.randomUUID()}/verify`], ['POST', '/api/admin/courses'], ['DELETE', `/api/admin/courses/${crypto.randomUUID()}`]]) {
      expect((await m.req(method, path, method === 'GET' ? undefined : {})).status).toBe(403);
    }
  });

  it('a garbage or expired session cookie is treated as signed out', async () => {
    expect((await new Client('hex_session=not-a-real-token').get('/api/session')).status).toBe(401);
    const m = await member();
    await sql("update sessions set expires_at = '2020-01-01T00:00:00Z' where user_id = ?", [m.id]);
    expect((await m.get('/api/session')).status).toBe(401);
  });

  it('local test hooks refuse requests a web page could send', async () => {
    const res = await fetch(`${APP}/__test/sql`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ sql: 'select 1' }) });
    expect(res.status).toBe(404);
  });

  it('local test hooks would be closed on Cloudflare (they need TEST_HOOKS and a local address)', async () => {
    const { readFileSync } = await import('node:fs');
    const cfg = readFileSync(new URL('../../wrangler.jsonc', import.meta.url), 'utf8');
    expect(cfg).not.toMatch(/TEST_HOOKS/);
    expect(cfg).toMatch(/"APP_URL": "https:\/\//);
  });
});

describe('Sign in from inside the HETMA community (embedded site, popup)', () => {
  const CHANNEL = 'c'.repeat(10) + 'Popup_Channel-1234';
  const payloadOf = async res => {
    const html = await res.text();
    const raw = /data-payload='([^']*)'/.exec(html)?.[1];
    return raw ? JSON.parse(raw) : null;
  };

  it('hands the session to the embedded page through the popup; the token works as a Bearer header and signs out', async () => {
    const mid = freshMember();
    const s = await fetch(`${APP}/auth/start?mode=signin&popup=${CHANNEL}`, { redirect: 'manual' });
    const cb = await approve(s, mid);
    const res = await callback(cb, txCookie(s));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/text\/html/);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-security-policy')).toMatch(/frame-ancestors 'none'/);
    const p = await payloadOf(res);
    expect(p).toMatchObject({ type: 'hex-auth', channel: CHANNEL, session: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), expiresAt: expect.any(Number) });
    // The token is a session: it works without any cookie …
    const bearer = { authorization: `Bearer ${p.session}` };
    const me = await fetch(`${APP}/api/me`, { headers: bearer });
    expect(me.status).toBe(200);
    expect((await me.json()).profile.mighty_member_id).toBe(String(mid));
    // … and signing out ends it.
    expect((await fetch(`${APP}/api/signout`, { method: 'POST', headers: { ...bearer, origin: APP } })).status).toBe(200);
    expect((await fetch(`${APP}/api/me`, { headers: bearer })).status).toBe(401);
  });

  it('reports failures to the popup page, refuses malformed tokens, and ignores a malformed channel', async () => {
    const s = await fetch(`${APP}/auth/start?mode=signin&popup=${CHANNEL}`, { redirect: 'manual' });
    const cb = await approve(s, freshMember());
    const replayed = await callback(cb); // no tx cookie: login CSRF
    expect(await payloadOf(replayed)).toEqual({ type: 'hex-auth', channel: CHANNEL, error: 'session_mismatch' });
    for (const h of ['Bearer short', `Bearer ${'x'.repeat(43)}`, `Basic ${'x'.repeat(43)}`]) expect((await fetch(`${APP}/api/me`, { headers: { authorization: h } })).status).toBe(401);
    const plain = await fetch(`${APP}/auth/start?mode=signin&popup=bad<channel>`, { redirect: 'manual' });
    const done = await callback(await approve(plain, freshMember()), txCookie(plain));
    expect(done.status).toBe(302); // normal sign-in, back to the site
  });

  it('pages may be framed by the HETMA community only', async () => {
    const res = await fetch(`${APP}/`);
    const csp = res.headers.get('content-security-policy') || '';
    expect(csp).toMatch(/frame-ancestors 'self' https:\/\/community\.hetma\.org https:\/\/\*\.mn\.co https:\/\/\*\.mightynetworks\.com/);
    expect(res.headers.get('x-frame-options')).toBeNull();
  });
});
