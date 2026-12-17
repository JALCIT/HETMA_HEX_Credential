// Member routes: who am I, my progress on each credential, uploads and viewing certificate files.
import { json, fail, now, today, uuid, isUuid, isDate, str, notFound, readJson } from '../lib/util.js';
import { recompute, recomputeOne, defsStatements, defsFrom, DEFS_COUNT } from '../lib/credential.js';
import { evaluate } from '../lib/rules.js';
import { syncBadge } from '../lib/mighty.js';
import { rateLimited } from '../lib/ratelimit.js';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
const TYPES = { 'application/pdf': { ext: 'pdf', magic: [0x25, 0x50, 0x44, 0x46] }, 'image/png': { ext: 'png', magic: [0x89, 0x50, 0x4e, 0x47] }, 'image/jpeg': { ext: 'jpg', magic: [0xff, 0xd8, 0xff] } };

export const session = (req, env, ctx, user) => json({ ok: true, user: { id: user.id, full_name: user.full_name, mighty_member_id: user.mighty_member_id, membership_tier: user.membership_tier, upload_blocked: user.upload_blocked }, role: user.role });

/** GET /api/me — re-checks credentials (an upload may have expired), then everything the dashboard needs. */
export async function me(req, env, ctx, user) {
  const r = await recompute(env, user.id);
  if (r.users.length) ctx.waitUntil(syncBadge(env, user.id));
  const db = env.DB;
  const res = await db.batch([
    ...defsStatements(db),
    db.prepare('select credential_type_id, slug, status, first_earned_at, earned_at, ended_at from member_credentials where user_id = ?').bind(user.id),
    db.prepare(`select c.id, c.name, c.url, c.hours, p.name as provider from courses c join providers p on p.id = c.provider_id where c.is_active = 1`),
    db.prepare('select id, code, name from designations order by sort_order'),
    db.prepare(`select id, course_id, designation_id, completion_date, expires_on, file_name, file_type,
                       status, verified_at, revoked_at, revoke_reason, submitted_at
                  from submissions where user_id = ? order by submitted_at desc`).bind(user.id),
    db.prepare(`select id, name, url, status, review_note, created_at from course_suggestions where user_id = ? order by created_at desc limit 20`).bind(user.id),
  ]);
  const defs = defsFrom(res);
  const [mine, courses, designations, subs, suggestions] = res.slice(DEFS_COUNT).map(x => x.results);
  const on = today();
  const live = subs.filter(s => s.status === 'active' && (!s.expires_on || s.expires_on >= on));
  const results = evaluate(defs, { courses: live.filter(s => s.course_id).map(s => s.course_id), designations: live.filter(s => s.designation_id).map(s => s.designation_id) });
  const status = Object.fromEntries(mine.map(m => [m.credential_type_id, m]));
  return json({
    ok: true,
    profile: { id: user.id, full_name: user.full_name, membership_tier: user.membership_tier, upload_blocked: user.upload_blocked, mighty_member_id: user.mighty_member_id },
    role: user.role,
    credentials: defs.types.map(t => ({
      id: t.id, key: t.key, name: t.name, description: t.description, prerequisite_id: t.prerequisite_id, electives_hours: t.electives_hours,
      status: status[t.id]?.status || 'none', slug: status[t.id]?.slug || null, earned_at: status[t.id]?.earned_at || null,
      progress: results[t.id],
    })),
    courses,
    designations: designations.map(d => ({ ...d,
      implied_by: defs.designationImplies.filter(i => i.implied_designation_id === d.id).map(i => i.designation_id),
      covers: defs.coverage.filter(c => c.designation_id === d.id).map(c => c.course_id), grants: defs.grants.filter(g => g.designation_id === d.id).map(g => g.credential_type_id) })),
    submissions: subs,
    suggestions,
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
  const courseId = meta.course_id ? str(meta.course_id) : null, designationId = meta.designation_id ? str(meta.designation_id) : null;
  if (Boolean(courseId) === Boolean(designationId)) return fail('bad_request', 'Choose the course or AVIXA credential this certificate is for.');
  if (courseId && (!isUuid(courseId) || !(await db.prepare('select 1 from courses where id = ? and is_active = 1').bind(courseId).first()))) {
    return fail('unknown_course', 'That course isn’t available.');
  }
  if (designationId && (!isUuid(designationId) || !(await db.prepare('select 1 from designations where id = ?').bind(designationId).first()))) {
    return fail('unknown_designation', 'That AVIXA credential isn’t available.');
  }
  const completion = str(meta.completion_date), expires = meta.expires_on ? str(meta.expires_on) : null;
  const tomorrow = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
  if (!isDate(completion) || completion > tomorrow || completion < '1990-01-01') return fail('bad_completion_date', 'Enter the date you completed the training.');
  if (expires !== null && (!isDate(expires) || expires < completion)) return fail('bad_expiry', 'The expiration date can’t be before the completion date.');
  if (designationId && (!expires || expires < today())) return fail('bad_expiry', 'Enter the date your AVIXA credential expires. Expired credentials don’t count.');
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
    await db.prepare(`insert into submissions (id, user_id, course_id, designation_id, completion_date, expires_on,
                        file_key, file_name, file_type, file_size, attested_at, submitted_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, user.id, courseId, designationId, completion, expires, key, fileName, fileType, stored?.size || size, t, t).run();
  } catch (e) {
    await env.FILES.delete(key);
    throw e;
  }
  const r = await recomputeOne(env, user.id);
  const badge = r.changed ? await syncBadge(env, user.id) : null;
  // Members only learn whether the badge update worked; details go to the audit log.
  return json({ ok: true, submission_id: id, earned: r.earned, ended: r.ended, badge: badge && { ok: badge.ok } });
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


/** POST /api/suggestions { name, url, provider?, cost?, credential_type_id?, role?, notes? } — a course a member thinks should count. */
export async function suggestCourse(req, env, ctx, user) {
  const body = await readJson(req);
  const t = s => str(s).trim();
  const v = { name: t(body.name), url: t(body.url), provider: t(body.provider) || null, cost: t(body.cost) || null, notes: t(body.notes) || null,
    credential_type_id: t(body.credential_type_id) || null, role: ['core', 'elective'].includes(body.role) ? body.role : null };
  if (!v.name || v.name.length > 200) return fail('invalid', 'Enter the course name (up to 200 characters).');
  if (v.url.length > 500 || !/^https?:\/\/[^\s<>"']+\.[^\s<>"']+$/i.test(v.url)) return fail('invalid', 'Enter the course’s web address, starting with https://');
  if (v.provider && v.provider.length > 120) return fail('invalid', 'Keep the provider under 120 characters.');
  if (v.cost && v.cost.length > 60) return fail('invalid', 'Keep the cost short, like “Free” or “$199”.');
  if (v.notes && v.notes.length > 1000) return fail('invalid', 'Keep the note under 1,000 characters.');
  if (v.credential_type_id && !(isUuid(v.credential_type_id) && await env.DB.prepare('select 1 from credential_types where id = ?').bind(v.credential_type_id).first())) return fail('invalid', 'Pick a credential track, or “Not sure”.');
  if (user.upload_blocked) return fail('uploads_paused', 'Your account is paused. Contact HETMA for details.');
  if (await rateLimited(env, user.id, 'suggest', 10, 24 * 60 * 60 * 1000)) return fail('rate_limited', 'Thanks! That’s the most suggestions for one day. Try again tomorrow.');
  const id = uuid();
  await env.DB.prepare(`insert into course_suggestions (id, user_id, name, url, provider, cost, credential_type_id, role, notes, created_at)
                        values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, user.id, v.name, v.url, v.provider, v.cost, v.credential_type_id, v.role, v.notes, now()).run();
  return json({ ok: true, id });
}

/** DELETE /api/suggestions/:id — a member withdraws their own suggestion while it's still under review. */
export async function withdrawSuggestion(req, env, ctx, user, { id }) {
  const s = isUuid(id) ? await env.DB.prepare('select status from course_suggestions where id = ? and user_id = ?').bind(id, user.id).first() : null;
  if (!s) return notFound();
  if (s.status !== 'new') return fail('reviewed', 'HETMA has already reviewed this suggestion, so it can’t be withdrawn.');
  await env.DB.prepare('delete from course_suggestions where id = ? and user_id = ?').bind(id, user.id).run();
  return json({ ok: true });
}

/**
 * GET /api/directory — for signed-in members: who holds each HEx credential (active)
 * and each AVIXA credential (current proof; CTS includes members who hold it through
 * CTS-D or CTS-I). Names and credential pages only: no member IDs, emails or files.
 */
export async function directory(req, env) {
  const db = env.DB;
  const [types, desigs, hex, avixa, own, implies] = await db.batch([
    db.prepare('select id, key, name from credential_types order by sort_order, name'),
    db.prepare('select id, code, name from designations order by sort_order'),
    db.prepare(`select mc.credential_type_id, mc.user_id, u.full_name, mc.slug, mc.earned_at from member_credentials mc join users u on u.id = mc.user_id
                 where mc.status = 'active'`),
    db.prepare(`select md.designation_id, md.user_id, u.full_name from member_designations md join users u on u.id = md.user_id where md.badge_desired = 1`),
    db.prepare(`select distinct user_id, designation_id from submissions
                 where designation_id is not null and status = 'active' and (expires_on is null or expires_on >= ?)`).bind(today()),
    db.prepare('select designation_id, implied_designation_id from designation_implies'),
  ]);
  const name = r => r.full_name || 'HETMA member';
  const byName = (a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
  const holds = new Set(own.results.map(o => `${o.user_id}|${o.designation_id}`));
  const code = Object.fromEntries(desigs.results.map(d => [d.id, d.code]));
  return json({
    ok: true,
    sections: [
      ...types.results.map(t => ({ kind: 'hex', key: t.key, name: t.name,
        holders: hex.results.filter(h => h.credential_type_id === t.id).map(h => ({ name: name(h), since: h.earned_at, slug: h.slug })).sort(byName) })),
      ...desigs.results.map(d => ({ kind: 'avixa', key: d.code, name: d.code, title: d.name,
        holders: avixa.results.filter(a => a.designation_id === d.id).map(a => {
          // Held through a higher AVIXA credential (CTS through CTS-D or CTS-I)?
          const via = holds.has(`${a.user_id}|${d.id}`) ? null
            : implies.results.filter(i => i.implied_designation_id === d.id && holds.has(`${a.user_id}|${i.designation_id}`)).map(i => code[i.designation_id]);
          return { name: name(a), ...(via?.length ? { through: via.join(', ') } : {}) };
        }).sort(byName) })),
    ],
  });
}
