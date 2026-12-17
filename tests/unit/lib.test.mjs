import { describe, it, expect, vi, afterEach } from 'vitest';
import { itemStatus, progressOf, credentialId, checkFile, isExpired } from '../../src/lib/credential.js';
import { loadConfig, lookupTier } from '../../worker/lib/mighty.js';
import { sha256 as pkceChallenge, readCookie, randomToken } from '../../worker/lib/util.js';

const sub = (course, extra = {}) => ({ course_id: course, status: 'active', verified_at: null, expires_on: null, ...extra });

describe('course status and progress', () => {
  it('prefers a verified, unexpired upload', () => {
    const s = [sub('a'), sub('a', { verified_at: '2026-09-02' })];
    expect(itemStatus('a', s, 'course_id', '2026-10-20').status).toBe('verified');
  });
  it('with a renewal uploaded, shows the one that lasts longest', () => {
    const s = [sub('a', { id: 'old', expires_on: '2027-01-31', verified_at: '2026-09-02' }), sub('a', { id: 'new', expires_on: '2030-01-31' })];
    expect(itemStatus('a', s, 'course_id', '2026-10-20')).toMatchObject({ status: 'uploaded', submission: { id: 'new' } });
  });
  it('reports expired, revoked and not started', () => {
    expect(itemStatus('a', [sub('a', { expires_on: '2026-01-01' })], 'course_id', '2026-10-20').status).toBe('expired');
    expect(itemStatus('a', [sub('a', { status: 'revoked' })], 'course_id', '2026-10-20').status).toBe('revoked');
    expect(itemStatus('a', [], 'course_id', '2026-10-20').status).toBe('none');
  });
  it('an upload expiring today still counts', () => {
    expect(itemStatus('a', [sub('a', { expires_on: '2026-10-20' })], 'course_id', '2026-10-20').status).toBe('uploaded');
  });
  it('works for AVIXA proof too', () => {
    expect(itemStatus('d', [{ ...sub(null), designation_id: 'd' }], 'designation_id', '2026-10-20').status).toBe('uploaded');
  });
  it('progress counts electives only up to the number needed', () => {
    expect(progressOf({ coreMet: 3, coreTotal: 5, electivesCounted: 6, electivesRequired: 4 })).toEqual({ done: 7, total: 9 });
  });
});

describe('credential ID', () => {
  it('formats from the slug and year', () => {
    expect(credentialId('4cb918a1ffff0000aaaa1111', '2026-10-20T12:00:00Z')).toBe('HETMA-2026-4CB9-18A1');
    expect(credentialId('', null)).toBe('');
  });
});

describe('file check', () => {
  const file = (bytes, type, size) => new File([new Uint8Array(bytes), new Uint8Array(Math.max(0, size - bytes.length))], 'x', { type });
  it('accepts real PDF, PNG and JPG headers', async () => {
    expect(await checkFile(file([0x25, 0x50, 0x44, 0x46], 'application/pdf', 500))).toBe('');
    expect(await checkFile(file([0x89, 0x50, 0x4e, 0x47], 'image/png', 500))).toBe('');
    expect(await checkFile(file([0xff, 0xd8, 0xff], 'image/jpeg', 500))).toBe('');
  });
  it('rejects disguised, empty, oversized and other files', async () => {
    expect(await checkFile(file([0x3c, 0x68], 'application/pdf', 500))).toMatch(/doesn’t look like/);
    expect(await checkFile(file([0x25, 0x50, 0x44, 0x46], 'application/pdf', 10))).toMatch(/empty/);
    expect(await checkFile(file([0x25, 0x50, 0x44, 0x46], 'application/pdf', 11 * 1024 * 1024))).toMatch(/10 MB/);
    expect(await checkFile(file([0x25], 'text/html', 500))).toMatch(/PDF, PNG or JPG/);
    expect(await checkFile(null)).toMatch(/Choose/);
  });
});

describe('Mighty sign-in helpers', () => {
  it('computes the PKCE S256 challenge (RFC 7636 appendix B)', async () => {
    expect(await pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });
  it('random tokens are URL-safe and unique', () => {
    const a = randomToken(32), b = randomToken(32);
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
  });
  it('reads one cookie by name', () => {
    const req = new Request('https://x', { headers: { cookie: 'a=1; hex_session=abc%3D; b=2' } });
    expect(readCookie(req, 'hex_session')).toBe('abc=');
    expect(readCookie(req, 'missing')).toBeNull();
  });
  it('defaults to the HETMA community and its plans', () => {
    const c = loadConfig({ APP_URL: 'https://hex.hetma.org/' });
    expect(c.issuer).toBe('https://community.hetma.org');
    expect(c.authorizeUrl).toBe('https://community.hetma.org/oauth/authorize');
    expect(c.callbackUrl).toBe('https://hex.hetma.org/auth/callback');
    expect([c.planGeneral, c.planHigherEd]).toEqual(['1736546', '1819684']);
  });
  afterEach(() => vi.unstubAllGlobals());
  it('maps Mighty plans to a membership tier', async () => {
    const cfg = loadConfig({ MIGHTY_ADMIN_API_KEY: 'k', MIGHTY_NETWORK: 'n' });
    const fake = (items, status = 200) => vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ items }), { status }));
    fake([{ id: 1736546 }, { id: 1819684 }]); expect((await lookupTier(cfg, 1)).tier).toBe('higher_ed');
    fake([{ id: 1736546 }]); expect((await lookupTier(cfg, 1)).tier).toBe('general');
    fake([]); expect((await lookupTier(cfg, 1)).tier).toBe('none');
    fake([], 404); expect((await lookupTier(cfg, 1)).reason).toBe('plans_http_404');
    expect((await lookupTier(loadConfig({}), 1)).reason).toBe('not_configured');
  });
  it('trims stray spaces from pasted secrets', () => {
    const c = loadConfig({ MIGHTY_CLIENT_SECRET: ' s3cret\n', MIGHTY_ADMIN_API_KEY: 'key ' });
    expect([c.clientSecret, c.adminKey]).toEqual(['s3cret', 'key']);
  });
});
