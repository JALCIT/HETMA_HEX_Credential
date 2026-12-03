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
  /** PUT /api/uploads like the browser: the file as the body, the form in X-Upload-Meta. `target` is a course ID or { designation_id }. */
  upload(target, extra = {}, { bytes = PDF(), type = 'application/pdf', name = 'certificate.pdf' } = {}) {
    const ids = typeof target === 'string' ? { course_id: target } : target;
    const meta = { completion_date: '2026-09-01', expires_on: null, file_name: name, file_type: type, attested: true, ...ids, ...extra };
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

/** The program: { types: {key: row}, core(key), electives(key), course(name), designation(code) }. */
export async function program() {
  const types = Object.fromEntries((await sql('select * from credential_types')).map(t => [t.key, t]));
  const links = await sql('select l.*, c.name, c.hours from credential_courses l join courses c on c.id = l.course_id where c.is_active = 1 order by l.sort_order');
  const courses = Object.fromEntries((await sql('select id, name from courses')).map(c => [c.name, c.id]));
  const desig = Object.fromEntries((await sql('select id, code from designations')).map(d => [d.code, d.id]));
  const of = (key, role) => links.filter(l => l.credential_type_id === types[key].id && l.role === role).map(l => l.course_id);
  const hours = Object.fromEntries(links.map(l => [l.course_id, l.hours]));
  return { types, core: k => of(k, 'core'), electives: k => of(k, 'elective'), course: n => courses[n], designation: c => desig[c], hours: id => hours[id] || 0 };
}
/** Uploads every core course and the electives needed for a credential. Returns the last upload result. */
export async function complete(client, key, P, { skip = [] } = {}) {
  let last;
  await sql('delete from rate_limit_hits where user_id = ?', [client.id]); // tests upload far faster than people do
  // Enough electives for the credential: by course count and/or hours (smallest hours first,
  // so tests don't rely on one huge course).
  const t = P.types[key], pool = P.electives(key).filter(c => !skip.includes(c) && !P.core(key).includes(c));
  const electives = [];
  let h = 0;
  for (const c of [...pool].sort((a, b) => (P.hours(a) || 999) - (P.hours(b) || 999))) {
    if (electives.length >= (t.electives_required || 0) && h >= (t.electives_hours || 0)) break;
    if (t.electives_hours && !P.hours(c) && electives.length >= (t.electives_required || 0)) continue;
    electives.push(c); h += P.hours(c);
  }
  for (const c of [...P.core(key), ...electives]) if (!skip.includes(c)) last = (await client.upload(c)).data;
  return last;
}
export const credOf = async (userId, key) => (await sql(`select mc.* from member_credentials mc join credential_types t on t.id = mc.credential_type_id
                                                         where mc.user_id = ? and t.key = ?`, [userId, key]))[0];
export const BASIC_BADGE = 25410134;
export const uuid = () => randomUUID();
