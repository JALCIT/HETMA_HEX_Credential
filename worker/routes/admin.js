// HETMA staff routes. Every handler re-checks the caller's role here; the browser
// hiding a button is never the only protection. Every staff action is audited.
import { json, fail, forbidden, now, uuid, isUuid, str, bools, parseDetails, readJson, notFound } from '../lib/util.js';
import { audit, auditStmt, diff } from '../lib/audit.js';
import { recompute, recomputeOne } from '../lib/credential.js';
import { syncBadge, syncPendingBadges } from '../lib/mighty.js';
import { rateLimited } from '../lib/ratelimit.js';

const SUBMISSION_COLS = `s.id, s.user_id, u.full_name as member_name, u.mighty_member_id, u.membership_tier,
  s.course_id, s.designation_id, coalesce(co.name, d.name) as item_name, coalesce(pr.name, 'AVIXA') as provider_name, d.code as designation_code,
  s.completion_date, s.expires_on, s.file_name, s.file_type, s.attested_at, s.status, s.verified_at, s.revoked_at, s.revoke_reason, s.submitted_at,
  (select group_concat(t.name, ', ') from member_credentials mc join credential_types t on t.id = mc.credential_type_id
    where mc.user_id = s.user_id and mc.status = 'active') as credentials_held, u.upload_blocked`;
const SUBMISSION_FROM = `from submissions s join users u on u.id = s.user_id left join courses co on co.id = s.course_id
  left join providers pr on pr.id = co.provider_id left join designations d on d.id = s.designation_id`;
const FILTERS = {
  all: '1 = 1',
  unverified: "s.status = 'active' and s.verified_at is null",
  verified: "s.status = 'active' and s.verified_at is not null",
  revoked: "s.status = 'revoked'",
};
const like = q => `%${String(q || '').trim().toLowerCase().replace(/[\\%_]/g, c => `\\${c}`)}%`;
const limitOf = (v, d = 50) => Math.min(Math.max(Number(v) || d, 1), 200);

// ---------------------------------------------------------------- uploads
/** GET /api/admin/uploads?filter=&search=&limit=&offset= */
export async function listUploads(req, env, ctx, user) {
  const p = new URL(req.url).searchParams;
  const where = FILTERS[p.get('filter')] || FILTERS.unverified;
  const q = like(p.get('search'));
  const rows = (await env.DB.prepare(`select ${SUBMISSION_COLS}, count(*) over () as total_count ${SUBMISSION_FROM}
      where ${where} and (lower(u.full_name) like ?1 escape '\\' or lower(coalesce(co.name, d.name || ' ' || d.code)) like ?1 escape '\\' or lower(coalesce(pr.name, 'avixa')) like ?1 escape '\\')
      order by s.submitted_at desc, s.id limit ?2 offset ?3`).bind(q, limitOf(p.get('limit')), Math.max(Number(p.get('offset')) || 0, 0)).all()).results;
  return json({ ok: true, rows: rows.map(r => bools(r, ['upload_blocked'])) });
}

/** GET /api/admin/uploads/random — a random unchecked upload that isn't your own (unless you're a super admin). */
export async function randomUpload(req, env, ctx, user) {
  const row = await env.DB.prepare(`select ${SUBMISSION_COLS} ${SUBMISSION_FROM}
      where s.status = 'active' and s.verified_at is null and (s.user_id <> ? or ?) order by random() limit 1`)
    .bind(user.id, user.role === 'super_admin' ? 1 : 0).first();
  return json({ ok: true, row: row ? bools(row, ['upload_blocked']) : null });
}

// Admins can't review their own uploads (someone else checks them); super admins can,
// and the audit entry says so.
const canReview = (user, ownerId) => ownerId !== user.id || user.role === 'super_admin';
const selfNote = (user, ownerId) => (ownerId === user.id ? { self_review: true } : {});

async function loadSubmission(env, id) {
  return isUuid(id) ? env.DB.prepare('select * from submissions where id = ?').bind(id).first() : null;
}
async function afterChange(env, ownerId) {
  const r = await recomputeOne(env, ownerId);
  const badge = r.changed ? await syncBadge(env, ownerId) : null;
  return { user_id: ownerId, credential_changed: r.changed, earned: r.earned, ended: r.ended, badge };
}

/** POST /api/admin/uploads/:id/verify */
export async function verifyUpload(req, env, ctx, user, { id }) {
  const s = await loadSubmission(env, id);
  if (!s) return fail('not_found', 'That upload no longer exists.');
  if (!canReview(user, s.user_id)) return fail('own_upload', 'You can’t review your own upload.');
  if (s.status !== 'active') return fail('not_active', 'Restore the upload before verifying it.');
  if (s.verified_at) return json({ ok: true, already: true });
  const db = env.DB;
  await db.batch([
    db.prepare('update submissions set verified_at = ?, verified_by = ? where id = ? and verified_at is null').bind(now(), user.id, s.id),
    auditStmt(db, { actor: user.id, action: 'verify_upload', targetUser: s.user_id, targetType: 'submission', targetId: s.id, details: selfNote(user, s.user_id) }),
  ]);
  return json({ ok: true });
}

/** POST /api/admin/uploads/:id/revoke { reason } */
export async function revokeUpload(req, env, ctx, user, { id }) {
  const reason = str((await readJson(req)).reason).trim();
  if (await rateLimited(env, user.id, 'review', 300, 5 * 60 * 1000)) return fail('rate_limited', 'Too many review actions. Wait a few minutes.');
  if (reason.length < 3 || reason.length > 1000) return fail('reason_required', 'Add a reason so the member knows why.');
  const s = await loadSubmission(env, id);
  if (!s) return fail('not_found', 'That upload no longer exists.');
  if (!canReview(user, s.user_id)) return fail('own_upload', 'You can’t review your own upload.');
  if (s.status === 'revoked') return fail('already_revoked', 'That upload is already revoked.');
  const db = env.DB;
  await db.batch([
    db.prepare(`update submissions set status = 'revoked', revoked_at = ?, revoked_by = ?, revoke_reason = ?, verified_at = null, verified_by = null where id = ?`).bind(now(), user.id, reason, s.id),
    auditStmt(db, { actor: user.id, action: 'revoke_upload', targetUser: s.user_id, targetType: 'submission', targetId: s.id, details: { reason, ...selfNote(user, s.user_id) } }),
  ]);
  return json({ ok: true, ...(await afterChange(env, s.user_id)) });
}

/** POST /api/admin/uploads/:id/restore */
export async function restoreUpload(req, env, ctx, user, { id }) {
  const s = await loadSubmission(env, id);
  if (!s) return fail('not_found', 'That upload no longer exists.');
  if (!canReview(user, s.user_id)) return fail('own_upload', 'You can’t review your own upload.');
  if (s.status === 'active') return fail('not_revoked', 'That upload isn’t revoked.');
  const db = env.DB;
  await db.batch([
    db.prepare(`update submissions set status = 'active', revoked_at = null, revoked_by = null, revoke_reason = null where id = ?`).bind(s.id),
    auditStmt(db, { actor: user.id, action: 'restore_upload', targetUser: s.user_id, targetType: 'submission', targetId: s.id, details: selfNote(user, s.user_id) }),
  ]);
  return json({ ok: true, ...(await afterChange(env, s.user_id)) });
}

// ---------------------------------------------------------------- members
/** GET /api/admin/members?search=&limit= */
export async function listMembers(req, env, ctx, user) {
  const p = new URL(req.url).searchParams;
  const db = env.DB;
  const [rows, types, designations, stats] = await db.batch([
    db.prepare(`select u.id as user_id, u.full_name, u.mighty_member_id, u.membership_tier, u.tier_checked_at, u.upload_blocked, u.blocked_reason,
                       u.last_sign_in_at, sr.role as staff_role,
                       (select json_group_array(json_object('credential_type_id', mc.credential_type_id, 'status', mc.status, 'slug', mc.slug, 'earned_at', mc.earned_at,
                                 'badge_desired', mc.badge_desired, 'badge_awarded', mc.badge_awarded, 'badge_error', mc.badge_error))
                          from member_credentials mc where mc.user_id = u.id) as credentials,
                       (select json_group_array(json_object('designation_id', md.designation_id, 'badge_desired', md.badge_desired, 'badge_awarded', md.badge_awarded, 'badge_error', md.badge_error))
                          from member_designations md where md.user_id = u.id) as avixa,
                       (select count(*) from submissions s where s.user_id = u.id) as uploads_total,
                       count(*) over () as total_count
                  from users u left join staff_roles sr on sr.user_id = u.id
                 where lower(u.full_name) like ?1 escape '\\' or u.mighty_member_id like ?1 escape '\\'
                 order by u.last_sign_in_at desc, u.created_at desc limit ?2`).bind(like(p.get('search')), limitOf(p.get('limit'))),
    db.prepare('select id, key, name, badge_id from credential_types order by sort_order, name'),
    db.prepare('select id, code, badge_id from designations order by sort_order'),
    // Totals for the summary at the top: members, active HEx credentials, current AVIXA credentials
    // (CTS includes members who hold it through CTS-D or CTS-I).
    db.prepare(`select 'members' as kind, null as id, count(*) as n from users
                union all select 'credential', credential_type_id, count(*) from member_credentials where status = 'active' group by credential_type_id
                union all select 'avixa', designation_id, count(*) from member_designations where badge_desired = 1 group by designation_id`),
  ]);
  const st = stats.results;
  return json({
    ok: true, types: types.results, designations: designations.results,
    stats: {
      members: st.find(s => s.kind === 'members')?.n || 0,
      credentials: Object.fromEntries(st.filter(s => s.kind === 'credential').map(s => [s.id, s.n])),
      avixa: Object.fromEntries(st.filter(s => s.kind === 'avixa').map(s => [s.id, s.n])),
    },
    rows: rows.results.map(r => ({
      ...bools(r, ['upload_blocked']),
      credentials: JSON.parse(r.credentials || '[]').map(c => bools(c, ['badge_desired', 'badge_awarded'])),
      avixa: JSON.parse(r.avixa || '[]').map(c => bools(c, ['badge_desired', 'badge_awarded'])),
    })),
  });
}

/** POST /api/admin/members/:id/block { blocked, reason } */
export async function setUploadBlock(req, env, ctx, user, { id }) {
  const body = await readJson(req);
  const blocked = body.blocked === true;
  const reason = str(body.reason).trim() || null;
  if (id === user.id) return fail('self', 'You can’t change this on your own account.');
  if (blocked && (!reason || reason.length > 1000)) return fail('reason_required', 'Add a reason for pausing uploads.');
  const db = env.DB;
  const r = await db.prepare('update users set upload_blocked = ?, blocked_reason = ?, updated_at = ? where id = ?').bind(blocked ? 1 : 0, blocked ? reason : null, now(), id).run();
  if (!r.meta.changes) return fail('not_found', 'That member doesn’t exist.');
  await audit(db, { actor: user.id, action: blocked ? 'block_uploads' : 'unblock_uploads', targetUser: id, targetType: 'profile', targetId: id, details: { reason } });
  return json({ ok: true });
}

/** POST /api/admin/members/:id/sync-badge */
export async function retryBadge(req, env, ctx, user, { id }) {
  if (!isUuid(id)) return notFound();
  return json(await syncBadge(env, id, { force: true }));
}

/** POST /api/admin/members/:id/role { role: 'admin' | 'super_admin' | null } — super admins only. */
export async function setRole(req, env, ctx, user, { id }) {
  if (user.role !== 'super_admin') return forbidden('Only super admins can manage the team.');
  const role = (await readJson(req)).role ?? null;
  if (role !== null && role !== 'admin' && role !== 'super_admin') return fail('bad_role', 'Pick Admin or Super admin.');
  const db = env.DB;
  if (!isUuid(id) || !(await db.prepare('select 1 from users where id = ?').bind(id).first())) return fail('not_found', 'That member doesn’t exist.');
  const cur = (await db.prepare('select role from staff_roles where user_id = ?').bind(id).first())?.role || null;
  if (cur === role) return json({ ok: true });
  // Never leave the team without a super admin: the check is part of the change itself,
  // so two super admins demoting each other at once can't both succeed.
  const keepsOne = "(role <> 'super_admin' or (select count(*) from staff_roles where role = 'super_admin') > 1)";
  const r = role === null
    ? await db.prepare(`delete from staff_roles where user_id = ? and ${keepsOne}`).bind(id).run()
    : cur === null
      ? await db.prepare('insert into staff_roles (user_id, role, granted_by, granted_at) values (?, ?, ?, ?) on conflict (user_id) do nothing').bind(id, role, user.id, now()).run()
      : await db.prepare(`update staff_roles set role = ?, granted_by = ?, granted_at = ? where user_id = ? and ${role === 'super_admin' ? '1 = 1' : keepsOne}`).bind(role, user.id, now(), id).run();
  if (!r.meta.changes) return cur === 'super_admin' ? fail('last_super_admin', 'Add another super admin before removing the last one.') : fail('conflict', 'The team changed at the same time. Reload and try again.');
  await audit(db, { actor: user.id, action: 'set_role', targetUser: id, targetType: 'profile', targetId: id, details: { from: cur, to: role } });
  return json({ ok: true });
}

// ---------------------------------------------------------------- program setup
// Credentials (HEx Basic / Networking / Audio), where each course sits in them (core or
// elective), courses accepted instead of a core course, courses and which AVIXA
// credentials cover them, and providers. Every change is audited, and anything that can
// change who holds a credential re-checks everyone and updates Mighty badges.

/** GET /api/admin/program — everything, including hidden courses. */
export async function getProgram(req, env) {
  const db = env.DB;
  const [types, courses, providers, links, alts, designations, coverage, used, grants, implies] = await db.batch([
    db.prepare('select id, key, name, description, sort_order, electives_required, electives_hours, prerequisite_id, badge_id from credential_types order by sort_order, name'),
    db.prepare('select id, provider_id, name, url, hours, notes, is_active from courses order by name collate nocase'),
    db.prepare('select id, name, website_url from providers order by name collate nocase'),
    db.prepare('select credential_type_id, course_id, role, label, sort_order from credential_courses order by sort_order'),
    db.prepare('select credential_type_id, course_id, alt_course_id from core_alternatives'),
    db.prepare('select id, code, name, badge_id from designations order by sort_order'),
    db.prepare('select designation_id, course_id from designation_courses'),
    db.prepare('select course_id, count(*) as n from submissions where course_id is not null group by course_id'),
    db.prepare('select designation_id, credential_type_id from designation_grants'),
    db.prepare('select course_id, implied_course_id from course_implies'),
  ]);
  return json({
    ok: true, types: types.results, courses: courses.results.map(c => bools(c, ['is_active'])), providers: providers.results,
    links: links.results, alternatives: alts.results, designations: designations.results, coverage: coverage.results, grants: grants.results, implies: implies.results,
    uploads: Object.fromEntries(used.results.map(u => [u.course_id, u.n])),
  });
}

/** After the program changes, re-check everyone and update badges (the rest wait for the scheduled job). */
async function recheckEveryone(env) {
  const r = await recompute(env);
  const changed = r.users.length;
  const sync = changed ? await syncPendingBadges(env, 1, 15) : { synced: 0, failed: 0 }; // one now keeps this request under D1's 50 queries; the scheduled job does the rest
  return { changed, badges_updated: sync.synced - sync.failed, badges_waiting: Math.max(changed - sync.synced, 0) + sync.failed };
}

const loadType = (env, id) => (isUuid(id) ? env.DB.prepare('select * from credential_types where id = ?').bind(id).first() : null);
const loadCourse = (env, id) => (isUuid(id) ? env.DB.prepare('select * from courses where id = ?').bind(id).first() : null);

/** PUT /api/admin/credential-types/:id { name, description, electives_required, electives_hours, prerequisite_id, badge_id } */
export async function updateType(req, env, ctx, user, { id }) {
  const before = await loadType(env, id);
  if (!before) return fail('not_found', 'That credential no longer exists.');
  const body = await readJson(req);
  const name = str(body.name).trim();
  const description = str(body.description).trim() || null;
  const electives = Number(body.electives_required ?? 0);
  const hours = body.electives_hours === null || body.electives_hours === '' || body.electives_hours === undefined ? null : Number(body.electives_hours);
  const prereq = body.prerequisite_id ? str(body.prerequisite_id) : null;
  const badge = body.badge_id === null || body.badge_id === '' || body.badge_id === undefined ? null : String(body.badge_id).trim();
  if (!name || name.length > 80) return fail('invalid', 'Enter a name (up to 80 characters).');
  if (description && description.length > 1000) return fail('invalid', 'Keep the description under 1,000 characters.');
  if (!Number.isInteger(electives) || electives < 0 || electives > 50) return fail('invalid', 'Elective courses needed must be a whole number from 0 to 50.');
  if (hours !== null && (!Number.isFinite(hours) || hours < 0 || hours > 500)) return fail('invalid', 'Elective hours needed must be a number from 0 to 500 (or blank).');
  if (badge !== null && !/^[1-9][0-9]{0,17}$/.test(badge)) return fail('invalid', 'The Mighty badge ID is a number (find it in Mighty → Admin → Badges).');
  if (badge !== before.badge_id && user.role !== 'super_admin') return forbidden('Only super admins can change the Mighty badge.');
  if (prereq) {
    const types = (await env.DB.prepare('select id, prerequisite_id from credential_types').all()).results;
    const byId = Object.fromEntries(types.map(t => [t.id, t.prerequisite_id]));
    if (!(prereq in byId) || prereq === id) return fail('invalid', 'Pick another credential as the prerequisite.');
    for (let cur = prereq, n = 0; cur; cur = byId[cur], n++) if (cur === id || n > 20) return fail('invalid', 'That would make the credentials require each other.');
  }
  const values = { name, description, electives_required: electives, electives_hours: hours, prerequisite_id: prereq, badge_id: badge };
  const changes = diff(before, values, Object.keys(values));
  if (!Object.keys(changes).length) return json({ ok: true, recheck: null });
  const stmts = [
    env.DB.prepare('update credential_types set name = ?, description = ?, electives_required = ?, electives_hours = ?, prerequisite_id = ?, badge_id = ?, updated_at = ? where id = ?')
      .bind(name, description, electives, hours, prereq, badge, now(), id),
    auditStmt(env.DB, { actor: user.id, action: 'update_credential_types', targetType: 'credential_types', targetId: id, details: { name, ...changes } }),
  ];
  // New badge: members who hold this credential get it at the next sync.
  if ('badge_id' in changes) stmts.push(env.DB.prepare('update member_credentials set badge_awarded = 0, badge_error = null where credential_type_id = ?').bind(id));
  await env.DB.batch(stmts);
  const affects = 'electives_required' in changes || 'electives_hours' in changes || 'prerequisite_id' in changes || 'badge_id' in changes;
  return json({ ok: true, recheck: affects ? await recheckEveryone(env) : null });
}

/** Statements that put a course in a credential as core/elective, or take it out (role null). */
async function linkStatements(env, user, typeId, courseId, role, label) {
  const db = env.DB;
  const cur = await db.prepare('select role, label from credential_courses where credential_type_id = ? and course_id = ?').bind(typeId, courseId).first();
  const nextLabel = role === 'core' ? (label === undefined ? cur?.label ?? null : label) : null;
  if ((cur?.role || null) === role && (cur?.label ?? null) === nextLabel) return [];
  const details = { credential_type_id: typeId, course_id: courseId, from: cur?.role || null, to: role, ...(nextLabel !== (cur?.label ?? null) ? { label: nextLabel } : {}) };
  const stmts = [];
  if (!role) stmts.push(db.prepare('delete from credential_courses where credential_type_id = ? and course_id = ?').bind(typeId, courseId));
  else if (!cur) {
    stmts.push(db.prepare(`insert into credential_courses (credential_type_id, course_id, role, label, sort_order)
                           values (?1, ?2, ?3, ?4, (select coalesce(max(sort_order), 0) + 10 from credential_courses where credential_type_id = ?1))`).bind(typeId, courseId, role, nextLabel));
  } else {
    stmts.push(db.prepare('update credential_courses set role = ?, label = ? where credential_type_id = ? and course_id = ?').bind(role, nextLabel, typeId, courseId));
    // Electives don't have "accepted instead" courses.
    if (role !== 'core') stmts.push(db.prepare('delete from core_alternatives where credential_type_id = ? and course_id = ?').bind(typeId, courseId));
  }
  stmts.push(auditStmt(db, { actor: user.id, action: 'set_course_role', targetType: 'credential_courses', targetId: courseId, details }));
  return stmts;
}
const roleOf = v => (v === 'core' || v === 'elective' ? v : null);
const labelOf = v => (v === undefined ? undefined : str(v).trim().slice(0, 120) || null);

/** PUT /api/admin/credential-types/:id/courses/:courseId { role: 'core' | 'elective' | null, label } */
export async function setCourseRole(req, env, ctx, user, { id, courseId }) {
  if (!(await loadType(env, id))) return fail('not_found', 'That credential no longer exists.');
  if (!(await loadCourse(env, courseId))) return fail('not_found', 'That course no longer exists.');
  const body = await readJson(req);
  const stmts = await linkStatements(env, user, id, courseId, roleOf(body.role), labelOf(body.label));
  if (!stmts.length) return json({ ok: true, recheck: null });
  await env.DB.batch(stmts);
  return json({ ok: true, recheck: await recheckEveryone(env) });
}

/** PUT /api/admin/credential-types/:id/courses/:courseId/alternatives { course_ids } */
export async function setAlternatives(req, env, ctx, user, { id, courseId }) {
  const db = env.DB;
  const link = isUuid(id) && isUuid(courseId) ? await db.prepare('select role from credential_courses where credential_type_id = ? and course_id = ?').bind(id, courseId).first() : null;
  if (!link) return fail('not_found', 'That course isn’t in this credential any more.');
  if (link.role !== 'core') return fail('not_core', 'Only core courses can have other courses accepted instead.');
  const body = await readJson(req);
  const want = new Set((Array.isArray(body.course_ids) ? body.course_ids : []).filter(c => isUuid(c) && c !== courseId));
  if (want.size > 20) return fail('invalid', 'Pick up to 20 courses.');
  const valid = new Set((await db.prepare('select id from courses where id in (select value from json_each(?))').bind(JSON.stringify([...want])).all()).results.map(r => r.id));
  const have = new Set((await db.prepare('select alt_course_id from core_alternatives where credential_type_id = ? and course_id = ?').bind(id, courseId).all()).results.map(r => r.alt_course_id));
  const add = [...valid].filter(c => !have.has(c)), remove = [...have].filter(c => !want.has(c));
  if (!add.length && !remove.length) return json({ ok: true, recheck: null });
  await db.batch([
    db.prepare(`insert or ignore into core_alternatives (credential_type_id, course_id, alt_course_id) select ?1, ?2, value from json_each(?3)`).bind(id, courseId, JSON.stringify(add)),
    db.prepare(`delete from core_alternatives where credential_type_id = ?1 and course_id = ?2 and alt_course_id in (select value from json_each(?3))`).bind(id, courseId, JSON.stringify(remove)),
    auditStmt(db, { actor: user.id, action: 'set_alternatives', targetType: 'core_alternatives', targetId: courseId, details: { credential_type_id: id, course_id: courseId, added: add, removed: remove } }),
  ]);
  return json({ ok: true, recheck: await recheckEveryone(env) });
}

async function courseValues(env, body) {
  const name = str(body.name).trim();
  const providerId = str(body.provider_id);
  const url = str(body.url).trim() || null;
  const notes = str(body.notes).trim() || null;
  const hours = body.hours === null || body.hours === '' || body.hours === undefined ? null : Number(body.hours);
  if (!name || name.length > 200) return { error: 'Enter the course name (up to 200 characters).' };
  if (!isUuid(providerId) || !(await env.DB.prepare('select 1 from providers where id = ?').bind(providerId).first())) return { error: 'Pick the provider.' };
  if (url && (url.length > 500 || !/^https:\/\/[^\s<>"']+$/.test(url))) return { error: 'Enter a link starting with https:// (or leave it blank).' };
  if (hours !== null && (!Number.isFinite(hours) || hours < 0 || hours > 1000)) return { error: 'Hours must be a number from 0 to 1,000 (or blank).' };
  if (notes && notes.length > 1000) return { error: 'Keep the notes under 1,000 characters.' };
  return { values: { name, provider_id: providerId, url, hours, notes, is_active: body.is_active === false ? 0 : 1 } };
}
const dupCourse = e => /UNIQUE/i.test(String(e?.message)) ? fail('duplicate', 'This provider already has a course with that name.') : null;

/** Roles in each credential and AVIXA coverage, from the course form. Returns statements and whether rules changed. */
async function courseExtras(env, user, courseId, body) {
  const db = env.DB;
  const stmts = [];
  if (body.roles && typeof body.roles === 'object') {
    const types = (await db.prepare('select id from credential_types').all()).results.map(t => t.id);
    for (const t of types) if (t in body.roles) stmts.push(...await linkStatements(env, user, t, courseId, roleOf(body.roles[t]), undefined));
  }
  if (Array.isArray(body.covered_by)) {
    const valid = (await db.prepare('select id from designations').all()).results.map(d => d.id);
    const want = new Set(body.covered_by.filter(d => valid.includes(d)));
    const have = new Set((await db.prepare('select designation_id from designation_courses where course_id = ?').bind(courseId).all()).results.map(r => r.designation_id));
    for (const d of want) if (!have.has(d)) {
      stmts.push(db.prepare('insert or ignore into designation_courses (designation_id, course_id) values (?, ?)').bind(d, courseId));
      stmts.push(auditStmt(db, { actor: user.id, action: 'add_coverage', targetType: 'designation_courses', targetId: courseId, details: { designation_id: d, course_id: courseId } }));
    }
    for (const d of have) if (!want.has(d)) {
      stmts.push(db.prepare('delete from designation_courses where designation_id = ? and course_id = ?').bind(d, courseId));
      stmts.push(auditStmt(db, { actor: user.id, action: 'remove_coverage', targetType: 'designation_courses', targetId: courseId, details: { designation_id: d, course_id: courseId } }));
    }
  }
  if (Array.isArray(body.implies)) {
    // "Also counts as": doing this course counts these (lower-level) courses too.
    const valid = new Set((await db.prepare('select id from courses').all()).results.map(c => c.id));
    const want = new Set(body.implies.filter(c => valid.has(c) && c !== courseId));
    const have = new Set((await db.prepare('select implied_course_id from course_implies where course_id = ?').bind(courseId).all()).results.map(r => r.implied_course_id));
    for (const c of want) if (!have.has(c)) {
      stmts.push(db.prepare('insert or ignore into course_implies (course_id, implied_course_id) values (?, ?)').bind(courseId, c));
      stmts.push(auditStmt(db, { actor: user.id, action: 'add_implies', targetType: 'course_implies', targetId: courseId, details: { course_id: courseId, implied_course_id: c } }));
    }
    for (const c of have) if (!want.has(c)) {
      stmts.push(db.prepare('delete from course_implies where course_id = ? and implied_course_id = ?').bind(courseId, c));
      stmts.push(auditStmt(db, { actor: user.id, action: 'remove_implies', targetType: 'course_implies', targetId: courseId, details: { course_id: courseId, implied_course_id: c } }));
    }
  }
  return stmts;
}

/** POST /api/admin/courses { name, provider_id, url, hours, notes, roles: { typeId: role }, covered_by: [designation ids], implies: [course ids], suggestion_id? } */
export async function createCourse(req, env, ctx, user) {
  const body = await readJson(req);
  const { values, error } = await courseValues(env, body);
  if (error) return fail('invalid', error);
  const id = uuid(), t = now();
  try {
    await env.DB.batch([
      env.DB.prepare('insert into courses (id, provider_id, name, url, hours, notes, is_active, created_at, updated_at) values (?, ?, ?, ?, ?, ?, 1, ?, ?)')
        .bind(id, values.provider_id, values.name, values.url, values.hours, values.notes, t, t),
      auditStmt(env.DB, { actor: user.id, action: 'insert_courses', targetType: 'courses', targetId: id, details: values }),
    ]);
  } catch (e) { const d = dupCourse(e); if (d) return d; throw e; }
  const extra = await courseExtras(env, user, id, body);
  if (extra.length) await env.DB.batch(extra);
  if (isUuid(body.suggestion_id)) {
    // Added from a member's suggestion: mark it added and link the course.
    await env.DB.batch([
      env.DB.prepare(`update course_suggestions set status = 'added', course_id = ?, reviewed_by = ?, reviewed_at = ?, review_note = null where id = ? and status <> 'added'`).bind(id, user.id, t, body.suggestion_id),
      auditStmt(env.DB, { actor: user.id, action: 'review_suggestion', targetType: 'course_suggestions', targetId: body.suggestion_id, details: { name: values.name, status: 'added', course_id: id } }),
    ]);
  }
  return json({ ok: true, id, recheck: extra.length ? await recheckEveryone(env) : null });
}

/** PUT /api/admin/courses/:id — same body as create, plus is_active. */
export async function updateCourse(req, env, ctx, user, { id }) {
  const before = await loadCourse(env, id);
  if (!before) return fail('not_found', 'That course no longer exists.');
  const body = await readJson(req);
  const { values, error } = await courseValues(env, body);
  if (error) return fail('invalid', error);
  const changes = diff(before, values, Object.keys(values));
  const stmts = [];
  if (Object.keys(changes).length) {
    stmts.push(env.DB.prepare('update courses set name = ?, provider_id = ?, url = ?, hours = ?, notes = ?, is_active = ?, updated_at = ? where id = ?')
      .bind(values.name, values.provider_id, values.url, values.hours, values.notes, values.is_active, now(), id));
    stmts.push(auditStmt(env.DB, { actor: user.id, action: 'update_courses', targetType: 'courses', targetId: id, details: { name: values.name, ...changes } }));
  }
  const extra = await courseExtras(env, user, id, body);
  if (!stmts.length && !extra.length) return json({ ok: true, id, recheck: null });
  try { await env.DB.batch([...stmts, ...extra]); } catch (e) { const d = dupCourse(e); if (d) return d; throw e; }
  return json({ ok: true, id, recheck: extra.length || 'is_active' in changes ? await recheckEveryone(env) : null });
}

/** PUT /api/admin/designations/:id { grants: [credential type ids], badge_id } — what an AVIXA credential meets entirely, and its Mighty badge. */
export async function updateDesignation(req, env, ctx, user, { id }) {
  const db = env.DB;
  const d = isUuid(id) ? await db.prepare('select * from designations where id = ?').bind(id).first() : null;
  if (!d) return fail('not_found', 'That AVIXA credential no longer exists.');
  const body = await readJson(req);
  const stmts = [];
  if (Array.isArray(body.grants)) {
    const types = new Set((await db.prepare('select id from credential_types').all()).results.map(t => t.id));
    const want = new Set(body.grants.filter(t => types.has(t)));
    const have = new Set((await db.prepare('select credential_type_id from designation_grants where designation_id = ?').bind(id).all()).results.map(r => r.credential_type_id));
    const add = [...want].filter(t => !have.has(t)), remove = [...have].filter(t => !want.has(t));
    if (add.length || remove.length) {
      stmts.push(db.prepare('insert or ignore into designation_grants (designation_id, credential_type_id) select ?1, value from json_each(?2)').bind(id, JSON.stringify(add)));
      stmts.push(db.prepare('delete from designation_grants where designation_id = ?1 and credential_type_id in (select value from json_each(?2))').bind(id, JSON.stringify(remove)));
      stmts.push(auditStmt(db, { actor: user.id, action: 'set_avixa_grants', targetType: 'designation_grants', targetId: id, details: { code: d.code, added: add, removed: remove } }));
    }
  }
  if ('badge_id' in body) {
    const badge = body.badge_id === null || body.badge_id === '' ? null : String(body.badge_id).trim();
    if (badge !== null && !/^[1-9][0-9]{0,17}$/.test(badge)) return fail('invalid', 'The Mighty badge ID is a number (find it in Mighty → Admin → Badges).');
    if (badge !== d.badge_id) {
      if (user.role !== 'super_admin') return forbidden('Only super admins can change the Mighty badge.');
      stmts.push(db.prepare('update designations set badge_id = ? where id = ?').bind(badge, id));
      stmts.push(db.prepare('update member_designations set badge_awarded = 0, badge_error = null where designation_id = ?').bind(id)); // new badge goes on at the next sync
      stmts.push(auditStmt(db, { actor: user.id, action: 'update_designations', targetType: 'designations', targetId: id, details: { code: d.code, badge_id: { from: d.badge_id, to: badge } } }));
    }
  }
  if (!stmts.length) return json({ ok: true, recheck: null });
  await db.batch(stmts);
  return json({ ok: true, recheck: await recheckEveryone(env) });
}

/** PUT /api/admin/courses/:id/coverage { designation_ids } — which AVIXA credentials cover this course. */
export async function setCoverage(req, env, ctx, user, { id }) {
  if (!(await loadCourse(env, id))) return fail('not_found', 'That course no longer exists.');
  const ids = (await readJson(req)).designation_ids;
  if (!Array.isArray(ids)) return fail('invalid', 'Pick the AVIXA credentials that cover this course (or none).');
  const stmts = await courseExtras(env, user, id, { covered_by: ids });
  if (!stmts.length) return json({ ok: true, recheck: null });
  await env.DB.batch(stmts);
  return json({ ok: true, recheck: await recheckEveryone(env) });
}

/** DELETE /api/admin/courses/:id — super admins. Courses with uploads are hidden instead. */
export async function deleteCourse(req, env, ctx, user, { id }) {
  if (user.role !== 'super_admin') return forbidden('Only super admins can delete courses.');
  const c = await loadCourse(env, id);
  if (!c) return fail('not_found', 'That course no longer exists.');
  const used = (await env.DB.prepare('select count(*) as n from submissions where course_id = ?').bind(id).first()).n;
  if (used > 0) {
    if (c.is_active) {
      await env.DB.batch([
        env.DB.prepare('update courses set is_active = 0, updated_at = ? where id = ?').bind(now(), id),
        auditStmt(env.DB, { actor: user.id, action: 'update_courses', targetType: 'courses', targetId: id, details: { name: c.name, is_active: { from: 1, to: 0 } } }),
      ]);
    }
    return json({ ok: true, result: 'hidden', uploads: used, recheck: await recheckEveryone(env) });
  }
  await env.DB.batch([
    env.DB.prepare('delete from courses where id = ?').bind(id),
    auditStmt(env.DB, { actor: user.id, action: 'delete_courses', targetType: 'courses', targetId: id, details: { name: c.name } }),
  ]);
  return json({ ok: true, result: 'deleted', recheck: await recheckEveryone(env) });
}

function providerValues(body) {
  const name = str(body.name).trim();
  const url = str(body.website_url).trim() || null;
  if (!name || name.length > 120) return { error: 'Enter the provider’s name.' };
  if (url && (url.length > 500 || !/^https:\/\/[^\s<>"']+$/.test(url))) return { error: 'Enter a website starting with https:// (or leave it blank).' };
  return { values: { name, website_url: url } };
}
const dupName = e => /UNIQUE/i.test(String(e?.message)) ? fail('duplicate', 'There’s already a provider with that name.') : null;

/** POST /api/admin/providers */
export async function createProvider(req, env, ctx, user) {
  const { values, error } = providerValues(await readJson(req));
  if (error) return fail('invalid', error);
  const id = uuid();
  try {
    await env.DB.batch([
      env.DB.prepare('insert into providers (id, name, website_url, is_active, created_at) values (?, ?, ?, 1, ?)').bind(id, values.name, values.website_url, now()),
      auditStmt(env.DB, { actor: user.id, action: 'insert_providers', targetType: 'providers', targetId: id, details: values }),
    ]);
  } catch (e) { const d = dupName(e); if (d) return d; throw e; }
  return json({ ok: true, id });
}

/** PUT /api/admin/providers/:id */
export async function updateProvider(req, env, ctx, user, { id }) {
  const before = isUuid(id) ? await env.DB.prepare('select * from providers where id = ?').bind(id).first() : null;
  if (!before) return fail('not_found', 'That provider no longer exists.');
  const { values, error } = providerValues(await readJson(req));
  if (error) return fail('invalid', error);
  const changes = diff(before, values, Object.keys(values));
  if (!Object.keys(changes).length) return json({ ok: true, id });
  try {
    await env.DB.batch([
      env.DB.prepare('update providers set name = ?, website_url = ? where id = ?').bind(values.name, values.website_url, id),
      auditStmt(env.DB, { actor: user.id, action: 'update_providers', targetType: 'providers', targetId: id, details: changes }),
    ]);
  } catch (e) { const d = dupName(e); if (d) return d; throw e; }
  return json({ ok: true, id });
}

/** DELETE /api/admin/providers/:id — super admins, and only when no course uses it. */
export async function deleteProvider(req, env, ctx, user, { id }) {
  if (user.role !== 'super_admin') return forbidden('Only super admins can delete providers.');
  const p = isUuid(id) ? await env.DB.prepare('select * from providers where id = ?').bind(id).first() : null;
  if (!p) return fail('not_found', 'That provider no longer exists.');
  const used = (await env.DB.prepare('select count(*) as n from courses where provider_id = ?').bind(id).first()).n;
  if (used > 0) return fail('in_use', `${p.name} still has ${used} course${used === 1 ? '' : 's'}. Delete them or move them to another provider first.`);
  await env.DB.batch([
    env.DB.prepare('delete from providers where id = ?').bind(id),
    auditStmt(env.DB, { actor: user.id, action: 'delete_providers', targetType: 'providers', targetId: id, details: { name: p.name } }),
  ]);
  return json({ ok: true, result: 'deleted' });
}

// ---------------------------------------------------------------- audit
/** GET /api/admin/audit — latest 150 entries with names filled in. */
export async function listAudit(req, env) {
  const rows = (await env.DB.prepare(`select l.*, a.full_name as actor_name, t.full_name as target_name
      from audit_log l left join users a on a.id = l.actor left join users t on t.id = l.target_user
      order by l.id desc limit 150`).all()).results;
  return json({ ok: true, rows: rows.map(parseDetails) });
}

/** GET /api/admin/suggestions?status=new|added|declined|all — courses members suggested. */
export async function listSuggestions(req, env) {
  const status = new URL(req.url).searchParams.get('status') || 'new';
  const rows = await env.DB.prepare(`select s.*, u.full_name, u.mighty_member_id, r.full_name as reviewer_name, c.name as course_name
      from course_suggestions s join users u on u.id = s.user_id left join users r on r.id = s.reviewed_by left join courses c on c.id = s.course_id
     where ?1 = 'all' or s.status = ?1 order by s.created_at desc limit 200`).bind(['new', 'added', 'declined'].includes(status) ? status : 'all').all();
  const counts = await env.DB.prepare('select status, count(*) as n from course_suggestions group by status').all();
  return json({ ok: true, rows: rows.results, counts: Object.fromEntries(counts.results.map(c => [c.status, c.n])) });
}

/** POST /api/admin/suggestions/:id/review { status: 'declined' | 'new', note? } — decline with a note the member sees, or reopen. (Adding happens by creating the course.) */
export async function reviewSuggestion(req, env, ctx, user, { id }) {
  const s = isUuid(id) ? await env.DB.prepare('select * from course_suggestions where id = ?').bind(id).first() : null;
  if (!s) return fail('not_found', 'That suggestion no longer exists.');
  const body = await readJson(req);
  const status = body.status;
  const note = str(body.note).trim() || null;
  if (!['declined', 'new'].includes(status)) return fail('invalid', 'Choose decline or reopen.');
  if (note && note.length > 500) return fail('invalid', 'Keep the note under 500 characters.');
  const t = now();
  await env.DB.batch([
    status === 'new'
      ? env.DB.prepare(`update course_suggestions set status = 'new', reviewed_by = null, reviewed_at = null, review_note = null where id = ?`).bind(id)
      : env.DB.prepare(`update course_suggestions set status = 'declined', reviewed_by = ?, reviewed_at = ?, review_note = ? where id = ?`).bind(user.id, t, note, id),
    auditStmt(env.DB, { actor: user.id, action: 'review_suggestion', targetUser: s.user_id, targetType: 'course_suggestions', targetId: id, details: { name: s.name, status, ...(note ? { note } : {}) } }),
  ]);
  return json({ ok: true });
}

/** DELETE /api/admin/suggestions/:id — removes a suggestion (tests, spam, duplicates). Audited. A course added from it stays. */
export async function deleteSuggestion(req, env, ctx, user, { id }) {
  const s = isUuid(id) ? await env.DB.prepare('select id, user_id, name, status from course_suggestions where id = ?').bind(id).first() : null;
  if (!s) return fail('not_found', 'That suggestion no longer exists.');
  await env.DB.batch([
    env.DB.prepare('delete from course_suggestions where id = ?').bind(id),
    auditStmt(env.DB, { actor: user.id, action: 'delete_suggestion', targetUser: s.user_id, targetType: 'course_suggestions', targetId: id, details: { name: s.name, status: s.status } }),
  ]);
  return json({ ok: true });
}
