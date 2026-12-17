// Credential status in the database. Loads the program (credentials, courses, AVIXA
// coverage) and members' current uploads in a fixed number of queries, works out who
// meets what with the pure rules in rules.js, then records changes in a few
// statements, however many members there are (D1 allows 50 queries per request).
import { now, today } from './util.js';
import { evaluate, expandDesignations } from './rules.js';

/** Statements that load the program definition (run them inside a batch). */
export const defsStatements = db => [
  db.prepare('select id, key, name, description, sort_order, electives_required, electives_hours, prerequisite_id, badge_id from credential_types order by sort_order, name'),
  db.prepare(`select l.credential_type_id, l.course_id, l.role, l.label, l.sort_order, c.hours
                from credential_courses l join courses c on c.id = l.course_id where c.is_active = 1`),
  db.prepare(`select a.credential_type_id, a.course_id, a.alt_course_id
                from core_alternatives a join courses c on c.id = a.alt_course_id where c.is_active = 1`),
  db.prepare('select designation_id, course_id from designation_courses'),
  db.prepare('select designation_id, credential_type_id from designation_grants'),
  db.prepare(`select i.course_id, i.implied_course_id from course_implies i
                join courses a on a.id = i.course_id join courses b on b.id = i.implied_course_id where a.is_active = 1 and b.is_active = 1`),
  db.prepare('select designation_id, implied_designation_id from designation_implies'),
];
export const DEFS_COUNT = 7;
export const defsFrom = ([types, links, alts, coverage, grants, implies, designationImplies]) => ({ types: types.results, links: links.results, alts: alts.results, coverage: coverage.results, grants: grants.results, implies: implies.results, designationImplies: designationImplies.results });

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
  const held = heldByUser(res[DEFS_COUNT].results).get(userId) || EMPTY;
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
    userId
      ? db.prepare('select user_id, designation_id, badge_desired from member_designations where user_id = ?').bind(userId)
      : db.prepare('select user_id, designation_id, badge_desired from member_designations'),
  ]);
  const defs = defsFrom(res);
  const held = heldByUser(res[DEFS_COUNT].results);
  const mine = res[DEFS_COUNT + 1].results, avixaRows = res[DEFS_COUNT + 2].results;
  const current = new Map(mine.map(r => [`${r.user_id}|${r.credential_type_id}`, r.status]));
  const users = new Set(userId ? [userId] : [...held.keys(), ...mine.map(r => r.user_id), ...avixaRows.map(r => r.user_id)]);

  // AVIXA badges follow whether the member's proof is current (CTS-D or CTS-I proof also means CTS).
  const avixaNow = new Map(avixaRows.map(r => [`${r.user_id}|${r.designation_id}`, r.badge_desired]));
  const holds = new Map([...users].map(u => [u, expandDesignations(defs, held.get(u)?.designations)]));
  const avixaOn = [], avixaOff = [];
  for (const u of users) for (const d of holds.get(u)) if (avixaNow.get(`${u}|${d}`) !== 1) avixaOn.push([u, d]);
  for (const r of avixaRows) if (r.badge_desired === 1 && users.has(r.user_id) && !holds.get(r.user_id).has(r.designation_id)) avixaOff.push([r.user_id, r.designation_id]);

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
  if (avixaOn.length) {
    stmts.push(db.prepare(`insert into member_designations (user_id, designation_id, badge_desired, updated_at)
        select j.value ->> '$[0]', j.value ->> '$[1]', 1, ?1 from json_each(?2) j where true
        on conflict (user_id, designation_id) do update set badge_desired = 1, updated_at = excluded.updated_at`).bind(t, JSON.stringify(avixaOn)));
  }
  if (avixaOff.length) {
    stmts.push(db.prepare(`update member_designations set badge_desired = 0, updated_at = ?1
        where exists (select 1 from json_each(?2) j where j.value ->> '$[0]' = member_designations.user_id and j.value ->> '$[1]' = member_designations.designation_id)`).bind(t, JSON.stringify(avixaOff)));
  }
  if (stmts.length) await db.batch(stmts);
  const pair = ([user_id, credential_type_id, key]) => ({ user_id, credential_type_id, key });
  return {
    earned: earned.map(pair), ended: ended.map(pair),
    // Members whose credentials or AVIXA badges changed (their Mighty badges need a sync).
    users: [...new Set([...entries.map(e => e[1]), ...avixaOn.map(a => a[0]), ...avixaOff.map(a => a[0])])],
  };
}

/** One member: { changed, earned: [keys], ended: [keys] } for the UI. */
export async function recomputeOne(env, userId) {
  const r = await recompute(env, userId);
  return { changed: r.users.length > 0, earned: r.earned.map(e => e.key), ended: r.ended.map(e => e.key) };
}
