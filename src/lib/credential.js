// Pure helpers shared by the member, admin and public pages (unit tested).

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const FILE_TYPES = { 'application/pdf': 'PDF', 'image/png': 'PNG', 'image/jpeg': 'JPG' };

/** Badge artwork for a credential key (basic, networking, audio), or '' if there isn't one. */
const BADGES = new Set(['basic', 'networking', 'audio']);
export const badgeSrc = key => (BADGES.has(key) ? `/assets/badges/hex-${key}.png` : '');
const AVIXA = { 'CTS': 'cts', 'CTS-D': 'cts-d', 'CTS-I': 'cts-i', 'ANP': 'anp' };
export const avixaBadgeSrc = code => (AVIXA[code] ? `/assets/badges/avixa-${AVIXA[code]}.png` : '');

export const today = () => new Date().toISOString().slice(0, 10);
export const isExpired = (s, on = today()) => Boolean(s.expires_on && s.expires_on < on);

export function fmtDate(value) {
  if (!value) return '';
  const d = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00`) : new Date(value);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/**
 * Status of one course (or AVIXA credential) for one member, from their uploads:
 * none | uploaded | verified | expired | revoked, plus the upload it's based on.
 * `key` is 'course_id' or 'designation_id'.
 */
export function itemStatus(id, submissions, key = 'course_id', on = today()) {
  const mine = submissions.filter(s => s[key] === id);
  const active = mine.filter(s => s.status === 'active');
  // With a renewal uploaded, show the current upload that lasts longest (no expiry = longest).
  const lasts = s => s.expires_on || '9999-12-31';
  const current = active.filter(s => !isExpired(s, on)).sort((a, b) => lasts(b).localeCompare(lasts(a)) || Boolean(b.verified_at) - Boolean(a.verified_at))[0];
  if (current) return { status: current.verified_at ? 'verified' : 'uploaded', submission: current };
  if (active.length) return { status: 'expired', submission: active[0] };
  if (mine.length) return { status: 'revoked', submission: mine[0] };
  return { status: 'none', submission: null };
}

/**
 * How much of a credential is done, as whole steps for the progress ring: one step per
 * core course, plus elective steps (one per course needed, or one per 3 hours needed).
 * A credential met through an AVIXA credential is complete.
 */
export function progressOf(p) {
  const hoursSteps = p.electivesHoursRequired ? Math.ceil(p.electivesHoursRequired / 3) : 0;
  const electiveSteps = Math.max(p.electivesRequired || 0, hoursSteps);
  const total = p.coreTotal + electiveSteps;
  if (p.granted_by) return { done: total, total };
  const byCount = p.electivesRequired ? Math.min(p.electivesCounted, p.electivesRequired) / p.electivesRequired : 1;
  const byHours = p.electivesHoursRequired ? Math.min(p.electivesHours || 0, p.electivesHoursRequired) / p.electivesHoursRequired : 1;
  const electiveDone = electiveSteps ? Math.floor(Math.min(byCount, byHours) * electiveSteps) : 0;
  return { done: p.coreMet + electiveDone, total };
}

/** "12 hrs", "1 hr", "4.5 hrs" */
export const fmtHours = h => `${Number(h)} hr${Number(h) === 1 ? '' : 's'}`;

/** Human-friendly credential ID shown on the public page, e.g. HETMA-2026-3F9A-0C21. */
export function credentialId(slug, earnedAt) {
  if (!slug) return '';
  const year = earnedAt ? new Date(earnedAt).getUTCFullYear() : '';
  const s = slug.toUpperCase();
  return `HETMA-${year}-${s.slice(0, 4)}-${s.slice(4, 8)}`;
}

/** Checks a file by its first bytes, not just its name. Returns an error message or ''. */
export async function checkFile(file) {
  if (!file) return 'Choose your certificate file.';
  if (!FILE_TYPES[file.type]) return 'Upload a PDF, PNG or JPG file.';
  if (file.size > MAX_FILE_BYTES) return 'That file is over 10 MB. Export a smaller PDF or image and try again.';
  if (file.size < 100) return 'That file looks empty. Choose the certificate file again.';
  const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const starts = sig => sig.every((b, i) => head[i] === b);
  const ok = file.type === 'application/pdf' ? starts([0x25, 0x50, 0x44, 0x46])
    : file.type === 'image/png' ? starts([0x89, 0x50, 0x4e, 0x47])
    : starts([0xff, 0xd8, 0xff]);
  return ok ? '' : 'That file doesn’t look like a real PDF, PNG or JPG. Export it again and retry.';
}

export const SIGNIN_ERRORS = {
  denied: 'Sign-in was cancelled in Mighty.',
  expired: 'That sign-in took too long or was already used. Try again.',
  session_mismatch: 'Sign-in has to finish in the same browser it started in. Try again.',
  wrong_issuer: 'That sign-in didn’t come from the HETMA community. Try again.',
  token_exchange: 'Mighty didn’t accept the sign-in. Try again.',
  no_identity: 'Mighty didn’t tell us who you are. Try again.',
  account: 'We couldn’t set up your account. Try again, or contact HETMA.',
  session: 'We couldn’t start your session. Try again.',
  link: 'That sign-in link is no longer valid. Sign in again.',
  unavailable: 'Sign-in is unavailable right now. Try again in a few minutes.',
  mighty_error: 'Mighty reported a problem. Try again.',
  invalid_request: 'That sign-in link is incomplete. Try again.',
  new_tab: 'Sign-in has to finish in the same browser tab it started in. Try again from this tab.',
  storage: 'Your browser is blocking this site’s storage, which sign-in needs. Allow site data for this site, or try another browser.',
  busy: 'Too many sign-in attempts from this network. Wait a few minutes and try again.',
};
