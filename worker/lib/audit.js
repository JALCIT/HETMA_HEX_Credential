import { now } from './util.js';

/** A prepared audit insert (run it on its own or inside a batch). */
export const auditStmt = (db, { actor = null, action, targetUser = null, targetType = null, targetId = null, details = {} }) =>
  db.prepare('insert into audit_log (at, actor, action, target_user, target_type, target_id, details) values (?, ?, ?, ?, ?, ?, ?)')
    .bind(now(), actor, action, targetUser, targetType, targetId, JSON.stringify(details || {}));

export const audit = (db, entry) => auditStmt(db, entry).run();

/** Field-by-field changes between two rows (for edits to areas and providers). */
export function diff(before, after, keys) {
  const changes = {};
  for (const k of keys) if (k in after && before[k] !== after[k]) changes[k] = { from: before[k], to: after[k] };
  return changes;
}
