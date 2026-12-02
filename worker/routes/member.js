// Member routes: who am I, my progress, uploads and viewing certificate files.
import { json, fail, now, uuid, isUuid, isDate, str, bools, notFound } from '../lib/util.js';
import { recompute, recomputeOne } from '../lib/credential.js';
import { syncBadge } from '../lib/mighty.js';
import { rateLimited } from '../lib/ratelimit.js';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
const TYPES = { 'application/pdf': { ext: 'pdf', magic: [0x25, 0x50, 0x44, 0x46] }, 'image/png': { ext: 'png', magic: [0x89, 0x50, 0x4e, 0x47] }, 'image/jpeg': { ext: 'jpg', magic: [0xff, 0xd8, 0xff] } };

export const session = (req, env, ctx, user) => json({ ok: true, user: { id: user.id, full_name: user.full_name, mighty_member_id: user.mighty_member_id, membership_tier: user.membership_tier, upload_blocked: user.upload_blocked }, role: user.role });

/** GET /api/me — re-checks the credential (an upload may have expired), then everything the dashboard needs. */
export async function me(req, env, ctx, user) {
  const r = await recompute(env, user.id);
  if (r.earned.length || r.ended.length) ctx.waitUntil(syncBadge(env, user.id));
  const db = env.DB;
  const [cred, areas, providers, links, subs] = await db.batch([
    db.prepare('select slug, status, first_earned_at, earned_at, ended_at from credentials where user_id = ?').bind(user.id),
    db.prepare('select id, name, description, sort_order, is_required from competency_areas where is_active = 1 order by sort_order, name'),
    db.prepare('select id, name from providers where is_active = 1 order by name collate nocase'),
    db.prepare('select provider_id, area_id from provider_areas'),
    db.prepare(`select s.id, s.area_id, s.provider_id, s.provider_other, s.completion_date, s.expires_on, s.file_name, s.file_type,
                       s.status, s.verified_at, s.revoked_at, s.revoke_reason, s.submitted_at, p.name as provider_name
                  from submissions s left join providers p on p.id = s.provider_id
                 where s.user_id = ? order by s.submitted_at desc`).bind(user.id),
  ]);
  return json({
    ok: true,
    profile: { id: user.id, full_name: user.full_name, membership_tier: user.membership_tier, upload_blocked: user.upload_blocked, mighty_member_id: user.mighty_member_id },
    role: user.role,
    credential: cred.results[0] || null,
    areas: areas.results.map(a => bools(a, ['is_required'])),
    providers: providers.results,
    links: links.results,
    submissions: subs.results.map(s => ({ ...s, provider: s.provider_name ? { name: s.provider_name } : null })),
  });
}

/**
 * PUT /api/uploads — body is the file itself; the form fields come in the
 * X-Upload-Meta header (URI-encoded JSON). The file streams straight into R2, so a
 * 10 MB upload costs almost no CPU.
 */
export async function upload(req, env, ctx, user) {
  let meta;
  try { meta = JSON.parse(decodeURIComponent(req.headers.get('x-upload-meta') || '')); } catch { meta = null; }
  if (!meta || typeof meta !== 'object') return fail('bad_request', 'The upload was incomplete. Try again.');
  if (await rateLimited(env, user.id, 'submit', 20, 10 * 60 * 1000)) return fail('rate_limited', 'Too many uploads in a short time. Wait a few minutes and try again.');
  if (await rateLimited(env, user.id, 'submit_day', 60, 24 * 60 * 60 * 1000)) return fail('rate_limited', 'That’s the most uploads for one day. Try again tomorrow.');
  if (user.upload_blocked) return fail('uploads_paused', 'Uploads are paused on your account. Contact HETMA for details.');
  if (meta.attested !== true) return fail('attestation_required', 'Tick the statement to confirm the certificate is genuine.');
  const db = env.DB;
  const areaId = str(meta.area_id), providerId = meta.provider_id ? str(meta.provider_id) : null;
  let other = str(meta.provider_other).trim() || null;
  if (!isUuid(areaId) || !(await db.prepare('select 1 from competency_areas where id = ? and is_active = 1').bind(areaId).first())) {
    return fail('unknown_area', 'That competency area isn’t available.');
  }
  if (providerId) {
    if (!isUuid(providerId) || !(await db.prepare('select 1 from providers where id = ? and is_active = 1').bind(providerId).first())) {
      return fail('unknown_provider', 'Pick a provider from the list, or choose Other.');
    }
    other = null;
  } else if (!other || other.length > 120) return fail('provider_required', 'Enter the training provider’s name.');
  const completion = str(meta.completion_date), expires = meta.expires_on ? str(meta.expires_on) : null;
  const tomorrow = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
  if (!isDate(completion) || completion > tomorrow || completion < '1990-01-01') return fail('bad_completion_date', 'Enter the date you completed the training.');
  if (expires !== null && (!isDate(expires) || expires < completion)) return fail('bad_expiry', 'The expiration date can’t be before the completion date.');
  const fileType = str(meta.file_type), fileName = str(meta.file_name).trim().slice(0, 200);
  const type = TYPES[fileType];
  if (!type || !fileName) return fail('bad_file', 'Upload a PDF, PNG or JPG file.');
  const size = Number(req.headers.get('content-length') || 0);
  if (!size || size < 100 || !req.body) return fail('bad_file', 'That file looks empty. Choose the certificate file again.');
  if (size > MAX_FILE_BYTES) return fail('too_large', 'That file is over 10 MB. Export a smaller PDF or image and try again.');

  const key = `${user.id}/${uuid()}.${type.ext}`;
  await env.FILES.put(key, req.body, { httpMetadata: { contentType: fileType } });
  // Check the file really is what it claims, by its first bytes.
  const head = await env.FILES.get(key, { range: { offset: 0, length: 8 } });
  const bytes = head ? new Uint8Array(await head.arrayBuffer()) : new Uint8Array();
  if (!type.magic.every((b, i) => bytes[i] === b)) {
    await env.FILES.delete(key);
    return fail('bad_file', 'That file doesn’t look like a real PDF, PNG or JPG. Export it again and retry.');
  }
  const stored = await env.FILES.head(key);
  const id = uuid();
  const t = now();
  try {
    await db.prepare(`insert into submissions (id, user_id, area_id, provider_id, provider_other, completion_date, expires_on,
                        file_key, file_name, file_type, file_size, attested_at, submitted_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, user.id, areaId, providerId, other, completion, expires, key, fileName, fileType, stored?.size || size, t, t).run();
  } catch (e) {
    await env.FILES.delete(key);
    throw e;
  }
  const r = await recomputeOne(env, user.id);
  const badge = r.changed ? await syncBadge(env, user.id) : null;
  // Members only learn whether the badge update worked; details go to the audit log.
  return json({ ok: true, submission_id: id, credential_status: r.status, credential_changed: r.changed, badge: badge && { ok: badge.ok } });
}

/** GET /api/files/:id — the certificate, for its owner and HETMA staff only. */
export async function file(req, env, ctx, user, { id }) {
  if (!isUuid(id)) return notFound();
  const s = await env.DB.prepare('select user_id, file_key, file_name, file_type from submissions where id = ?').bind(id).first();
  if (!s || (s.user_id !== user.id && !user.role)) return notFound();
  const obj = await env.FILES.get(s.file_key);
  if (!obj) return notFound();
  return new Response(obj.body, {
    headers: {
      'Content-Type': s.file_type,
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(s.file_name)}`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; object-src 'self'; frame-ancestors 'self'",
    },
  });
}

