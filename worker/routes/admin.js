// HETMA staff routes. Every handler re-checks the caller's role here; the browser
// hiding a button is never the only protection. Every staff action is audited.
import { json, fail, forbidden, now, uuid, isUuid, str, bools, parseDetails, readJson, notFound } from '../lib/util.js';
import { audit, auditStmt, diff } from '../lib/audit.js';
import { recompute, recomputeOne } from '../lib/credential.js';
import { syncBadge, syncPendingBadges } from '../lib/mighty.js';
import { rateLimited } from '../lib/ratelimit.js';

const SUBMISSION_COLS = `s.id, s.user_id, u.full_name as member_name, u.mighty_member_id, u.membership_tier,
  s.area_id, a.name as area_name, coalesce(pr.name, s.provider_other || ' (other)') as provider_name, s.completion_date, s.expires_on,
  s.file_name, s.file_type, s.attested_at, s.status, s.verified_at, s.revoked_at, s.revoke_reason, s.submitted_at,
  c.status as credential_status, u.upload_blocked`;
const SUBMISSION_FROM = `from submissions s join users u on u.id = s.user_id join competency_areas a on a.id = s.area_id
  left join providers pr on pr.id = s.provider_id left join credentials c on c.user_id = s.user_id`;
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
      where ${where} and (lower(u.full_name) like ?1 escape '\\' or lower(a.name) like ?1 escape '\\' or lower(coalesce(pr.name, s.provider_other, '')) like ?1 escape '\\')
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
  return { user_id: ownerId, credential_status: r.status, credential_changed: r.changed, badge };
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
  const [rows, req_] = await db.batch([
    db.prepare(`select u.id as user_id, u.full_name, u.mighty_member_id, u.membership_tier, u.tier_checked_at, u.upload_blocked, u.blocked_reason,
                       u.last_sign_in_at, sr.role as staff_role, c.status as credential_status, c.earned_at, c.slug,
                       c.badge_desired, c.badge_awarded, c.badge_error,
                       (select count(distinct s.area_id) from submissions s join competency_areas a on a.id = s.area_id
                         where s.user_id = u.id and s.status = 'active' and a.is_active = 1 and a.is_required = 1
                           and (s.expires_on is null or s.expires_on >= ?3)) as areas_done,
                       (select count(*) from submissions s where s.user_id = u.id) as uploads_total,
                       count(*) over () as total_count
                  from users u left join credentials c on c.user_id = u.id left join staff_roles sr on sr.user_id = u.id
                 where lower(u.full_name) like ?1 escape '\\' or u.mighty_member_id like ?1 escape '\\'
                 order by u.last_sign_in_at desc, u.created_at desc limit ?2`).bind(like(p.get('search')), limitOf(p.get('limit')), new Date().toISOString().slice(0, 10)),
    db.prepare('select count(*) as n from competency_areas where is_active = 1 and is_required = 1'),
  ]);
  return json({ ok: true, required_areas: req_.results[0].n, rows: rows.results.map(r => bools(r, ['upload_blocked', 'badge_desired', 'badge_awarded'])) });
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

// ---------------------------------------------------------------- areas & providers
/** GET /api/admin/areas — every area and provider, including hidden ones. */
export async function listAreas(req, env) {
  const db = env.DB;
  const [areas, providers, links] = await db.batch([
    db.prepare('select id, name, description, sort_order, is_required, is_active from competency_areas order by sort_order, name'),
    db.prepare('select id, name, website_url, is_active from providers order by name collate nocase'),
    db.prepare('select provider_id, area_id from provider_areas'),
  ]);
  return json({ ok: true, areas: areas.results.map(a => bools(a, ['is_required', 'is_active'])), providers: providers.results.map(p => bools(p, ['is_active'])), links: links.results });
}

function areaValues(body) {
  const name = str(body.name).trim();
  const description = str(body.description).trim() || null;
  if (!name || name.length > 120) return { error: 'Enter a name for the area (up to 120 characters).' };
  if (description && description.length > 1000) return { error: 'Keep the description under 1,000 characters.' };
  const sort = Number.isFinite(Number(body.sort_order)) ? Math.round(Number(body.sort_order)) : 100;
  return { values: { name, description, sort_order: sort, is_required: body.is_required === false ? 0 : 1, is_active: body.is_active === false ? 0 : 1 } };
}

/** After the list of areas changes, re-check everyone and update badges (the rest wait for the hourly job). */
async function recheckEveryone(env) {
  const r = await recompute(env);
  const changed = r.earned.length + r.ended.length;
  const sync = changed ? await syncPendingBadges(env, 4) : { synced: 0, failed: 0 }; // stays well under D1's 50 queries per request
  return { changed, badges_updated: sync.synced - sync.failed, badges_waiting: Math.max(changed - sync.synced, 0) + sync.failed };
}

async function setProviderLinks(env, user, areaId, providerIds) {
  const db = env.DB;
  const want = new Set((Array.isArray(providerIds) ? providerIds : []).filter(isUuid));
  const have = new Set((await db.prepare('select provider_id from provider_areas where area_id = ?').bind(areaId).all()).results.map(r => r.provider_id));
  const stmts = [];
  for (const p of want) if (!have.has(p)) {
    stmts.push(db.prepare('insert or ignore into provider_areas (provider_id, area_id) select id, ? from providers where id = ?').bind(areaId, p));
    stmts.push(auditStmt(db, { actor: user.id, action: 'insert_provider_areas', targetType: 'provider_areas', targetId: p, details: { provider_id: p, area_id: areaId } }));
  }
  for (const p of have) if (!want.has(p)) {
    stmts.push(db.prepare('delete from provider_areas where provider_id = ? and area_id = ?').bind(p, areaId));
    stmts.push(auditStmt(db, { actor: user.id, action: 'delete_provider_areas', targetType: 'provider_areas', targetId: p, details: { provider_id: p, area_id: areaId } }));
  }
  if (stmts.length) await db.batch(stmts);
}

/** POST /api/admin/areas */
export async function createArea(req, env, ctx, user) {
  const body = await readJson(req);
  const { values, error } = areaValues(body);
  if (error) return fail('invalid', error);
  const id = uuid(), t = now();
  await env.DB.batch([
    env.DB.prepare('insert into competency_areas (id, name, description, sort_order, is_required, is_active, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, values.name, values.description, values.sort_order, values.is_required, values.is_active, t, t),
    auditStmt(env.DB, { actor: user.id, action: 'insert_competency_areas', targetType: 'competency_areas', targetId: id, details: values }),
  ]);
  await setProviderLinks(env, user, id, body.provider_ids);
  return json({ ok: true, id, recheck: values.is_active && values.is_required ? await recheckEveryone(env) : null });
}

/** PUT /api/admin/areas/:id */
export async function updateArea(req, env, ctx, user, { id }) {
  const body = await readJson(req);
  const before = isUuid(id) ? await env.DB.prepare('select * from competency_areas where id = ?').bind(id).first() : null;
  if (!before) return fail('not_found', 'That area no longer exists.');
  const { values, error } = areaValues(body);
  if (error) return fail('invalid', error);
  const changes = diff(before, values, Object.keys(values));
  if (Object.keys(changes).length) {
    await env.DB.batch([
      env.DB.prepare('update competency_areas set name = ?, description = ?, sort_order = ?, is_required = ?, is_active = ?, updated_at = ? where id = ?')
        .bind(values.name, values.description, values.sort_order, values.is_required, values.is_active, now(), id),
      auditStmt(env.DB, { actor: user.id, action: 'update_competency_areas', targetType: 'competency_areas', targetId: id, details: changes }),
    ]);
  }
  await setProviderLinks(env, user, id, body.provider_ids);
  const affects = 'is_required' in changes || 'is_active' in changes;
  return json({ ok: true, id, recheck: affects ? await recheckEveryone(env) : null });
}

/** DELETE /api/admin/areas/:id — super admins. Areas with uploads are hidden instead. */
export async function deleteArea(req, env, ctx, user, { id }) {
  if (user.role !== 'super_admin') return forbidden('Only super admins can delete areas.');
  const a = isUuid(id) ? await env.DB.prepare('select * from competency_areas where id = ?').bind(id).first() : null;
  if (!a) return fail('not_found', 'That area no longer exists.');
  const used = (await env.DB.prepare('select count(*) as n from submissions where area_id = ?').bind(id).first()).n;
  if (used > 0) {
    await env.DB.batch([
      env.DB.prepare('update competency_areas set is_active = 0, updated_at = ? where id = ?').bind(now(), id),
      auditStmt(env.DB, { actor: user.id, action: 'update_competency_areas', targetType: 'competency_areas', targetId: id, details: { is_active: { from: a.is_active, to: 0 } } }),
    ]);
    return json({ ok: true, result: 'hidden', uploads: used, recheck: await recheckEveryone(env) });
  }
  await env.DB.batch([
    env.DB.prepare('delete from competency_areas where id = ?').bind(id),
    auditStmt(env.DB, { actor: user.id, action: 'delete_competency_areas', targetType: 'competency_areas', targetId: id, details: { name: a.name } }),
  ]);
  return json({ ok: true, result: 'deleted', recheck: await recheckEveryone(env) });
}

function providerValues(body, existing) {
  const name = str(body.name).trim();
  const url = str(body.website_url).trim() || null;
  if (!name || name.length > 120) return { error: 'Enter the provider’s name.' };
  if (url && (url.length > 500 || !/^https:\/\/[^\s<>"']+$/.test(url))) return { error: 'Enter a website starting with https:// (or leave it blank).' };
  return { values: { name, website_url: url, is_active: existing && body.is_active === false ? 0 : 1 } };
}
const dupName = e => /UNIQUE/i.test(String(e?.message)) ? fail('duplicate', 'There’s already a provider with that name.') : null;

/** POST /api/admin/providers */
export async function createProvider(req, env, ctx, user) {
  const { values, error } = providerValues(await readJson(req), null);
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
  const { values, error } = providerValues(await readJson(req), before);
  if (error) return fail('invalid', error);
  const changes = diff(before, values, Object.keys(values));
  if (!Object.keys(changes).length) return json({ ok: true, id });
  try {
    await env.DB.batch([
      env.DB.prepare('update providers set name = ?, website_url = ?, is_active = ? where id = ?').bind(values.name, values.website_url, values.is_active, id),
      auditStmt(env.DB, { actor: user.id, action: 'update_providers', targetType: 'providers', targetId: id, details: changes }),
    ]);
  } catch (e) { const d = dupName(e); if (d) return d; throw e; }
  return json({ ok: true, id });
}

/** DELETE /api/admin/providers/:id — super admins. Providers with uploads are hidden instead. */
export async function deleteProvider(req, env, ctx, user, { id }) {
  if (user.role !== 'super_admin') return forbidden('Only super admins can delete providers.');
  const p = isUuid(id) ? await env.DB.prepare('select * from providers where id = ?').bind(id).first() : null;
  if (!p) return fail('not_found', 'That provider no longer exists.');
  const used = (await env.DB.prepare('select count(*) as n from submissions where provider_id = ?').bind(id).first()).n;
  if (used > 0) {
    await env.DB.batch([
      env.DB.prepare('update providers set is_active = 0 where id = ?').bind(id),
      auditStmt(env.DB, { actor: user.id, action: 'update_providers', targetType: 'providers', targetId: id, details: { is_active: { from: p.is_active, to: 0 } } }),
    ]);
    return json({ ok: true, result: 'hidden', uploads: used });
  }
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
