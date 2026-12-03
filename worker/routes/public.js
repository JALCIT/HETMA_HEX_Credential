// Public credential page data: member name, which credential, dates, the courses that
// make it up and whether it's active. Never files, contact details, AVIXA proof or
// why a credential ended.
import { json } from '../lib/util.js';
import { evaluateMember } from '../lib/credential.js';

export async function publicCredential(req, env, ctx, user, { slug }) {
  if (!/^[0-9a-f]{24}$/.test(slug || '')) return json({ found: false });
  const c = await env.DB.prepare(`select mc.user_id, mc.credential_type_id, mc.status, mc.earned_at, mc.first_earned_at, u.full_name, t.key, t.name as credential_name, t.description
                                    from member_credentials mc join users u on u.id = mc.user_id join credential_types t on t.id = mc.credential_type_id
                                   where mc.slug = ?`).bind(slug).first();
  if (!c) return json({ found: false });
  // Re-checked live, so an expired or revoked upload shows straight away.
  const { results } = await evaluateMember(env, c.user_id);
  const r = results[c.credential_type_id];
  const active = c.status === 'active' && Boolean(r?.met);
  let core = [], electives = [], metBy = null;
  if (active && r.granted_by) {
    const d = await env.DB.prepare('select code, name from designations where id = ?').bind(r.granted_by).first();
    metBy = d ? `AVIXA ${d.code} (${d.name})` : 'an AVIXA credential';
  } else if (active) {
    const ids = [...r.core.map(x => x.satisfied_by), ...r.electives.filter(e => e.counted).map(e => e.course_id)];
    const names = Object.fromEntries((await env.DB.prepare(`select c.id, c.name, p.name as provider from courses c join providers p on p.id = c.provider_id
                                                             where c.id in (select value from json_each(?))`).bind(JSON.stringify(ids)).all()).results.map(x => [x.id, `${x.name} (${x.provider})`]));
    core = r.core.map(x => names[x.satisfied_by]).filter(Boolean);
    electives = r.electives.filter(e => e.counted).map(e => names[e.course_id]).filter(Boolean);
  }
  return json({
    found: true, name: c.full_name, key: c.key, credential: c.credential_name, description: c.description,
    status: active ? 'active' : 'inactive', earned_at: c.earned_at, first_earned_at: c.first_earned_at, core, electives, met_by: metBy,
  }, 200, { 'Cache-Control': 'public, max-age=60' });
}
