// Integration-test helpers: talk to the local Worker exactly like the browser does
// (session cookie + same-origin requests, plain HTTP for sign-in redirects). The
// local-only test hooks are used just to arrange and inspect data.
import { randomUUID } from 'node:crypto';
import { APP, MIGHTY, signIn } from '../../dev/signin.mjs';
export { APP, MIGHTY, signIn };

const hook = async (path, init) => {
  const r = await fetch(`${APP}/__test/${path}`, { method: 'POST', ...init, headers: { 'x-test-hook': '1', ...(init?.headers || {}) } });
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
  return r.json();
};
export const sql = (query, params = []) => hook('sql', { body: JSON.stringify({ sql: query, params }), headers: { 'content-type': 'application/json' } }).then(r => r.rows);
export const runHourlyJob = () => hook('cron');
export const mockState = () => fetch(`${MIGHTY}/__mock/state`).then(r => r.json());

export const PDF = (label = 'cert') => Buffer.from(`%PDF-1.4\n% ${label}\n${'0'.repeat(200)}\n%%EOF\n`);

/** A browser session: cookie + same-origin headers. */
export class Client {
  constructor(cookie = null, id = null) { this.cookie = cookie; this.id = id; }
  async req(method, path, body, headers = {}) {
    const h = { origin: APP, ...headers };
    if (this.cookie) h.cookie = this.cookie;
    let payload = body;
    if (body !== undefined && !(body instanceof Uint8Array)) { payload = JSON.stringify(body); h['content-type'] ??= 'application/json'; }
    const res = await fetch(`${APP}${path}`, { method, headers: h, body: payload, redirect: 'manual' });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  }
  get(path) { return this.req('GET', path); }
  post(path, body = {}) { return this.req('POST', path, body); }
  put(path, body = {}) { return this.req('PUT', path, body); }
  del(path) { return this.req('DELETE', path); }
  /** PUT /api/uploads like the browser: the file as the body, the form in X-Upload-Meta. */
  upload(areaId, extra = {}, { bytes = PDF(), type = 'application/pdf', name = 'certificate.pdf' } = {}) {
    const meta = { area_id: areaId, provider_id: null, provider_other: 'Test Provider', completion_date: '2026-09-01', expires_on: null,
      file_name: name, file_type: type, attested: true, ...extra };
    return this.req('PUT', '/api/uploads', new Uint8Array(bytes), { 'content-type': type, 'x-upload-meta': encodeURIComponent(JSON.stringify(meta)) });
  }
}
export const anon = () => new Client();

let next = 3000 + Math.floor(Math.random() * 100000) * 2;
/** A fresh Mighty member ID (even = Higher Ed Hub, odd = General in the mock). */
export const freshMember = (higherEd = false) => (next += 2) + (higherEd ? 0 : 1);

/** Signs a new member in. Returns a Client with .id and .mightyId. */
export async function member(mightyId = freshMember()) {
  const s = await signIn(mightyId);
  if (!s.cookie) throw new Error(`sign-in failed for ${mightyId}: ${s.location}`);
  const [u] = await sql('select id from users where mighty_member_id = ?', [String(mightyId)]);
  const c = new Client(s.cookie, u.id);
  c.mightyId = String(mightyId);
  return c;
}
export async function newAdmin(role = 'admin') {
  const c = await member();
  await sql('insert into staff_roles (user_id, role, granted_at) values (?, ?, ?)', [c.id, role, new Date().toISOString()]);
  return c;
}

export const areas = () => sql('select id from competency_areas where is_active = 1 and is_required = 1 order by sort_order');
export async function completeAll(client) {
  let last;
  for (const a of await areas()) last = (await client.upload(a.id)).data;
  return last;
}
export const uuid = () => randomUUID();
