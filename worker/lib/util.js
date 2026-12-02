// Small shared helpers for the Worker. Web-standard APIs only.
const enc = new TextEncoder();

export const now = () => new Date().toISOString();
export const today = () => new Date().toISOString().slice(0, 10);
export const uuid = () => crypto.randomUUID();
export const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const randomToken = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)));
export const sha256 = async text => b64url(await crypto.subtle.digest('SHA-256', enc.encode(text)));
export const isUuid = v => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export const isDate = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
export const str = v => (typeof v === 'string' ? v : '');

const NO_STORE = { 'Cache-Control': 'no-store' };
export const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...NO_STORE, ...headers } });

/** Expected business outcome (the UI shows `message`). */
export const fail = (error, message, status = 200) => json({ ok: false, error, message }, status);
export const unauthorized = () => fail('not_signed_in', 'Sign in first.', 401);
export const forbidden = (message = 'Only HETMA admins can do that.') => fail('forbidden', message, 403);
export const notFound = () => fail('not_found', 'Not found.', 404);

export async function readJson(req) {
  try { const v = await req.json(); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}

export function readCookie(req, name) {
  for (const part of (req.headers.get('cookie') || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) { try { return decodeURIComponent(v.join('=')); } catch { return null; } }
  }
  return null;
}
export function cookie(name, value, { maxAge, secure, path = '/' }) {
  return `${name}=${encodeURIComponent(value)}; Path=${path}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

export const redirect = (location, headers = new Headers()) => {
  const h = new Headers(headers);
  h.set('Location', location); h.set('Cache-Control', 'no-store'); h.set('Referrer-Policy', 'no-referrer');
  return new Response(null, { status: 302, headers: h });
};

// D1 stores booleans as 0/1; the browser gets true/false.
export function bools(row, keys) {
  if (!row) return row;
  for (const k of keys) if (k in row) row[k] = row[k] === null ? null : Boolean(row[k]);
  return row;
}
export const parseDetails = r => { try { r.details = JSON.parse(r.details || '{}'); } catch { r.details = {}; } return r; };
