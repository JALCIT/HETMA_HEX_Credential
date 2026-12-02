// Credential completion. Everything is set-based (a few statements however many
// members there are) so it stays within D1's per-request query limit.
import { now, today } from './util.js';

// True when every active, required area has an active, unexpired upload for the
// credential row's member. Uses ?1 = today.
const COMPLETE = `(
  exists (select 1 from competency_areas where is_active = 1 and is_required = 1)
  and not exists (
    select 1 from competency_areas a
     where a.is_active = 1 and a.is_required = 1
       and not exists (
         select 1 from submissions s
          where s.user_id = credentials.user_id and s.area_id = a.id and s.status = 'active'
            and (s.expires_on is null or s.expires_on >= ?1))))`;

/**
 * Brings credential rows in line with uploads, for one member (userId) or everyone.
 * Returns { earned: [ids], ended: [ids] } — members whose credential changed.
 */
export async function recompute(env, userId = null) {
  const db = env.DB;
  const t = now();
  const who = userId ? 'and user_id = ?3' : '';
  const bind = userId ? [today(), t, userId] : [today(), t];
  const ensure = userId
    ? db.prepare('insert or ignore into credentials (user_id, updated_at) values (?, ?)').bind(userId, t)
    : db.prepare('insert or ignore into credentials (user_id, updated_at) select distinct user_id, ? from submissions').bind(t);
  const [, earned, ended] = await db.batch([
    ensure,
    db.prepare(`update credentials
                   set status = 'active', slug = coalesce(slug, lower(hex(randomblob(12)))),
                       first_earned_at = coalesce(first_earned_at, ?2), earned_at = ?2, ended_at = null,
                       badge_desired = 1, updated_at = ?2
                 where status <> 'active' ${who} and ${COMPLETE}
                 returning user_id`).bind(...bind),
    db.prepare(`update credentials
                   set status = 'inactive', ended_at = ?2, badge_desired = 0, updated_at = ?2
                 where status = 'active' ${who} and not ${COMPLETE}
                 returning user_id`).bind(...bind),
  ]);
  const result = { earned: earned.results.map(r => r.user_id), ended: ended.results.map(r => r.user_id) };
  const entries = [
    ...result.earned.map(id => ['credential_earned', id]),
    ...result.ended.map(id => ['credential_ended', id]),
  ];
  // One statement for all audit entries, however many members changed.
  if (entries.length) {
    await db.prepare(`insert into audit_log (at, actor, action, target_user, target_type, target_id, details)
                      select ?1, null, j.value ->> '$[0]', j.value ->> '$[1]', 'credential', j.value ->> '$[1]', '{}' from json_each(?2) j`)
      .bind(t, JSON.stringify(entries)).run();
  }
  return result;
}

/** One member: { status, changed } for the UI. */
export async function recomputeOne(env, userId) {
  const r = await recompute(env, userId);
  const changed = r.earned.length + r.ended.length > 0;
  const row = await env.DB.prepare('select status from credentials where user_id = ?').bind(userId).first();
  return { status: row?.status || 'none', changed };
}
