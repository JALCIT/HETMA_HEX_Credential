// Data access layer: plain fetch calls to this site's own API (same origin, session
// cookie). All authorization is enforced by the Worker; this module only shapes
// requests and turns failures into readable messages.

import { embedded, sessionToken, clearSession, popupSignIn } from './lib/embed.js';

export class ApiError extends Error { constructor(message, code, status) { super(message); this.code = code; this.status = status; } }

let onSignedOut = () => {};
export const whenSignedOut = fn => { onSignedOut = fn; };

// The embedded site sends its session token; elsewhere the cookie is enough.
const auth = () => { const t = sessionToken(); return t ? { Authorization: `Bearer ${t}` } : {}; };

async function call(method, path, body, headers = {}) {
  let res;
  try {
    res = await fetch(path, {
      method, credentials: 'same-origin',
      headers: { ...(body !== undefined && !(body instanceof Blob) ? { 'Content-Type': 'application/json' } : {}), ...auth(), ...headers },
      body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body),
    });
  } catch { throw new ApiError('Can’t reach the server. Check your connection and try again.', 'network'); }
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (res.status === 401) { clearSession(); onSignedOut(); throw new ApiError('Your session ended. Sign in again.', 'not_signed_in', 401); }
  if (!res.ok) throw new ApiError(data?.message || 'Something went wrong. Please try again.', data?.error || 'error', res.status);
  return data;
}
export const get = path => call('GET', path);
export const post = (path, body = {}) => call('POST', path, body);
export const put = (path, body = {}) => call('PUT', path, body);
export const del = path => call('DELETE', path);
const qs = params => new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();

// ---------------------------------------------------------------- session
/** { user, role } when signed in, otherwise null. */
export async function getSession() {
  try { return await get('/api/session'); } catch (e) { if (e.status === 401) return null; throw e; }
}
export const signOut = () => post('/api/signout').catch(() => null).finally(clearSession);
/** Sign-in happens on community.hetma.org; this just sends the browser there. */
/** Inside the HETMA community it opens a popup instead (resolves when signed in). */
export const startMightySignIn = (mode = 'signin') => {
  if (embedded) return popupSignIn(mode);
  location.assign(`/auth/start?mode=${mode === 'join' ? 'join' : 'signin'}`);
  return new Promise(() => {});
};
/** A certificate file for its owner or staff, as a blob (the embedded site can't use a plain link). */
export async function fetchFile(path) {
  let res;
  try { res = await fetch(path, { credentials: 'same-origin', headers: auth() }); } catch { throw new ApiError('Can’t reach the server. Check your connection and try again.', 'network'); }
  if (!res.ok) throw new ApiError(res.status === 404 ? 'That file isn’t available.' : 'Couldn’t open the file.', 'file', res.status);
  return res.blob();
}

// ---------------------------------------------------------------- member
export const loadMe = () => get('/api/me');
export const loadDirectory = () => get('/api/directory');
export const suggestCourse = values => post('/api/suggestions', values);
export const withdrawSuggestion = id => del(`/api/suggestions/${id}`);

/** Uploads the file and its details in one request. Returns the API's result. */
export function submitCertificate(file, meta) {
  return call('PUT', '/api/uploads', file, {
    'Content-Type': file.type,
    'X-Upload-Meta': encodeURIComponent(JSON.stringify({ ...meta, file_name: file.name.slice(0, 200), file_type: file.type, attested: true })),
  });
}
/** Address that shows a certificate to its owner or HETMA staff. */
export const fileUrl = submissionId => `/api/files/${encodeURIComponent(submissionId)}`;
export const publicCredential = slug => get(`/api/public/credentials/${encodeURIComponent(slug)}`);

// ---------------------------------------------------------------- admin
export const admin = {
  uploads: ({ filter, search, limit = 100 }) => get(`/api/admin/uploads?${qs({ filter, search, limit })}`).then(r => r.rows),
  randomUpload: () => get('/api/admin/uploads/random').then(r => r.row),
  verify: id => post(`/api/admin/uploads/${id}/verify`),
  revoke: (id, reason) => post(`/api/admin/uploads/${id}/revoke`, { reason }),
  restore: id => post(`/api/admin/uploads/${id}/restore`),
  members: ({ search, limit = 100 }) => get(`/api/admin/members?${qs({ search, limit })}`),
  setBlock: (userId, blocked, reason) => post(`/api/admin/members/${userId}/block`, { blocked, reason }),
  syncBadge: userId => post(`/api/admin/members/${userId}/sync-badge`).catch(e => ({ ok: false, message: e.message })),
  setRole: (userId, role) => post(`/api/admin/members/${userId}/role`, { role }),
  program: () => get('/api/admin/program'),
  updateType: (id, values) => put(`/api/admin/credential-types/${id}`, values),
  setCourseRole: (typeId, courseId, role, label) => put(`/api/admin/credential-types/${typeId}/courses/${courseId}`, label === undefined ? { role } : { role, label }),
  setAlternatives: (typeId, courseId, courseIds) => put(`/api/admin/credential-types/${typeId}/courses/${courseId}/alternatives`, { course_ids: courseIds }),
  createCourse: values => post('/api/admin/courses', values),
  updateCourse: (id, values) => put(`/api/admin/courses/${id}`, values),
  deleteCourse: id => del(`/api/admin/courses/${id}`),
  updateDesignation: (id, values) => put(`/api/admin/designations/${id}`, values),
  setCoverage: (id, designationIds) => put(`/api/admin/courses/${id}/coverage`, { designation_ids: designationIds }),
  createProvider: values => post('/api/admin/providers', values),
  updateProvider: (id, values) => put(`/api/admin/providers/${id}`, values),
  deleteProvider: id => del(`/api/admin/providers/${id}`),
  audit: () => get('/api/admin/audit').then(r => r.rows),
  suggestions: status => get(`/api/admin/suggestions?${qs({ status })}`),
  deleteSuggestion: id => del(`/api/admin/suggestions/${id}`),
  reviewSuggestion: (id, status, note) => post(`/api/admin/suggestions/${id}/review`, { status, note }),
};
