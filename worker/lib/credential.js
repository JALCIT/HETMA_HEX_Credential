// Credential status in the database. Loads the program (credentials, courses, AVIXA
// coverage) and members' current uploads in a fixed number of queries, works out who
// meets what with the pure rules in rules.js, then records changes in a few
// statements, however many members there are (D1 allows 50 queries per request).
import { now, today } from './util.js';
import { evaluate } from './rules.js';

/** Statements that load the program definition (run them inside a batch). */
export const defsStatements = db => [
  db.prepare('select id, key, name, description, sort_order, electives_required, prerequisite_id, badge_id from credential_types order by sort_order, name'),
  db.prepare(`select l.credential_type_id, l.course_id, l.role, l.label, l.sort_order
                from credential_courses l join courses c on c.id = l.course_id where c.is_active = 1`),
  db.prepare(`select a.credential_type_id, a.course_id, a.alt_course_id
                from core_alternatives a join courses c on c.id = a.alt_course_id where c.is_active = 1`),
  db.prepare('select designation_id, course_id from designation_courses'),
];
export const defsFrom = ([types, links, alts, coverage]) => ({ types: types.results, links: links.results, alts: alts.results, coverage: coverage.results });

/** Statement: what members currently hold (active, unexpired uploads). ?1 = today. */
export const heldStatement = (db, userId = null) =>
  db.prepare(`select user_id, course_id, designation_id from submissions
               where status = 'active' and (expires_on is null or expires_on >= ?1) ${userId ? 'and user_id = ?2' : ''}`)
    .bind(...(userId ? [today(), userId] : [today()]));

export function heldByUser(rows) {
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.user_id)) by.set(r.user_id, { courses: new Set(), designations: new Set() });
    const h = by.get(r.user_id);
    if (r.course_id) h.courses.add(r.course_id);
    if (r.designation_id) h.designations.add(r.designation_id);
  }
  return by;
}
const EMPTY = { courses: new Set(), designations: new Set() };

/** Rules result for one member, plus the definitions (for pages that show progress). */
export async function evaluateMember(env, userId) {
  const db = env.DB;
  const res = await db.batch([...defsStatements(db), heldStatement(db, userId)]);
  const defs = defsFrom(res);
  const held = heldByUser(res[4].results).get(userId) || EMPTY;
  return { defs, held, results: evaluate(defs, held) };
}

/**
 * Brings member_credentials in line with uploads and the program, for one member
 * (userId) or everyone. Returns { earned: [{user_id, credential_type_id}], ended: [...], users: [ids changed] }.
 * Status is worked out from one snapshot; if two changes land at once, the next
 * re-check (any page load, or the scheduled job) settles it.
 */
export async function recompute(env, userId = null) {
  const db = env.DB;
  const t = now();
  const res = await db.batch([
    ...defsStatements(db),
    heldStatement(db, userId),
    userId
      ? db.prepare('select user_id, credential_type_id, status from member_credentials where user_id = ?').bind(userId)
      : db.prepare('select user_id, credential_type_id, status from member_credentials'),
  ]);
  const defs = defsFrom(res);
  const held = heldByUser(res[4].results);
  const current = new Map(res[5].results.map(r => [`${r.user_id}|${r.credential_type_id}`, r.status]));
  const users = new Set(userId ? [userId] : [...held.keys(), ...res[5].results.map(r => r.user_id)]);

  const earned = [], ended = [];
  for (const u of users) {
    const results = evaluate(defs, held.get(u) || EMPTY);
    for (const type of defs.types) {
      const active = current.get(`${u}|${type.id}`) === 'active';
      if (results[type.id].met && !active) earned.push([u, type.id, type.key]);
      else if (!results[type.id].met && active) ended.push([u, type.id, type.key]);
    }
  }
  const stmts = [];
  if (earned.length) {
    stmts.push(db.prepare(`insert into member_credentials (user_id, credential_type_id, slug, status, first_earned_at, earned_at, badge_desired, updated_at)
        select j.value ->> '$[0]', j.value ->> '$[1]', lower(hex(randomblob(12))), 'active', ?1, ?1, 1, ?1 from json_each(?2) j where true
        on conflict (user_id, credential_type_id) do update set
          status = 'active', slug = coalesce(member_credentials.slug, excluded.slug),
          first_earned_at = coalesce(member_credentials.first_earned_at, excluded.first_earned_at),
          earned_at = excluded.earned_at, ended_at = null, badge_desired = 1, updated_at = excluded.updated_at
        where member_credentials.status <> 'active'`).bind(t, JSON.stringify(earned)));
  }
  if (ended.length) {
    stmts.push(db.prepare(`update member_credentials set status = 'inactive', ended_at = ?1, badge_desired = 0, updated_at = ?1
        where status = 'active' and exists (select 1 from json_each(?2) j
          where j.value ->> '$[0]' = member_credentials.user_id and j.value ->> '$[1]' = member_credentials.credential_type_id)`).bind(t, JSON.stringify(ended)));
  }
  const entries = [...earned.map(e => ['credential_earned', ...e]), ...ended.map(e => ['credential_ended', ...e])];
  if (entries.length) {
    // One statement for all audit entries, however many members changed.
    stmts.push(db.prepare(`insert into audit_log (at, actor, action, target_user, target_type, target_id, details)
        select ?1, null, j.value ->> '$[0]', j.value ->> '$[1]', 'credential', j.value ->> '$[2]', json_object('credential', j.value ->> '$[3]')
          from json_each(?2) j`).bind(t, JSON.stringify(entries)));
  }
  if (stmts.length) await db.batch(stmts);
  const pair = ([user_id, credential_type_id, key]) => ({ user_id, credential_type_id, key });
  return { earned: earned.map(pair), ended: ended.map(pair), users: [...new Set(entries.map(e => e[1]))] };
}

/** One member: { changed, earned: [keys], ended: [keys] } for the UI. */
export async function recomputeOne(env, userId) {
  const r = await recompute(env, userId);
  return { changed: r.users.length > 0, earned: r.earned.map(e => e.key), ended: r.ended.map(e => e.key) };
}
