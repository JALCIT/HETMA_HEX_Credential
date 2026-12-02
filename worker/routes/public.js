// Public credential page data: name, dates, areas and status only. Never files,
// contact details or why a credential ended.
import { json, today } from '../lib/util.js';

export async function publicCredential(req, env, ctx, user, { slug }) {
  if (!/^[0-9a-f]{24}$/.test(slug || '')) return json({ found: false });
  const c = await env.DB.prepare(`select c.user_id, c.status, c.earned_at, c.first_earned_at, u.full_name
                                    from credentials c join users u on u.id = c.user_id where c.slug = ?`).bind(slug).first();
  if (!c) return json({ found: false });
  const db = env.DB;
  const [areas, missing] = await db.batch([
    db.prepare('select name from competency_areas where is_active = 1 and is_required = 1 order by sort_order, name'),
    // Re-checked live, so an expired upload shows straight away.
    db.prepare(`select count(*) as n from competency_areas a where a.is_active = 1 and a.is_required = 1 and not exists (
                  select 1 from submissions s where s.user_id = ? and s.area_id = a.id and s.status = 'active'
                     and (s.expires_on is null or s.expires_on >= ?))`).bind(c.user_id, today()),
  ]);
  const active = c.status === 'active' && missing.results[0].n === 0 && areas.results.length > 0;
  return json({
    found: true, name: c.full_name, status: active ? 'active' : 'inactive', earned_at: c.earned_at, first_earned_at: c.first_earned_at,
    areas: active ? areas.results.map(a => a.name) : [],
  }, 200, { 'Cache-Control': 'public, max-age=60' });
}
