// Demo members for local development (needs the local stack's test hooks):
//   Alex Kim (1004)       super admin (BOOTSTRAP_MIGHTY_ID in .dev.vars)
//   Jordan Rivera (1001)  Higher Ed Hub, 7 of 10 areas uploaded
//   Priya Shah (1002)     General, every area uploaded: credential earned, badge on
//   Sam Newmember (1003)  no account yet (first sign-in creates it)
import { randomUUID } from 'node:crypto';
import { APP, signIn } from './signin.mjs';

const hook = (path, init) => fetch(`${APP}/__test/${path}`, { method: 'POST', ...init, headers: { 'x-test-hook': '1', ...(init?.headers || {}) } }).then(async r => { if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`); return r.json(); });
export const sql = (query, params = []) => hook('sql', { body: JSON.stringify({ sql: query, params }), headers: { 'content-type': 'application/json' } }).then(r => r.rows);
const PDF = name => Buffer.from(`%PDF-1.4\n% ${name}\n${'0'.repeat(200)}\n%%EOF\n`);

async function addUpload(userId, areaId, providerId, daysAgo) {
  const id = randomUUID(), key = `${userId}/${randomUUID()}.pdf`;
  const when = new Date(Date.now() - daysAgo * 864e5);
  await hook(`file?key=${encodeURIComponent(key)}`, { body: PDF(key), headers: { 'content-type': 'application/pdf' } });
  await sql(`insert into submissions (id, user_id, area_id, provider_id, provider_other, completion_date, file_key, file_name, file_type, file_size, attested_at, submitted_at)
             values (?, ?, ?, ?, ?, ?, ?, 'certificate.pdf', 'application/pdf', 220, ?, ?)`,
    [id, userId, areaId, providerId, providerId ? null : 'Vendor Academy', when.toISOString().slice(0, 10), key, when.toISOString(), when.toISOString()]);
}

for (const id of [1004, 1001, 1002]) await signIn(id);
const users = Object.fromEntries((await sql('select mighty_member_id, id from users')).map(u => [u.mighty_member_id, u.id]));
const areas = await sql('select a.id, a.code, (select provider_id from provider_areas p where p.area_id = a.id limit 1) as provider from competency_areas a order by sort_order');
// Jordan still needs Digital signage, AV design & standards, and Accessibility.
for (const [i, a] of areas.filter(x => !['SIG', 'DES', 'ADA'].includes(x.code)).entries()) await addUpload(users['1001'], a.id, a.provider, 30 - i);
for (const [i, a] of areas.entries()) await addUpload(users['1002'], a.id, i % 3 ? a.provider : null, 60 - i);
await hook('cron'); // credentials + Mighty badges catch up, as the hourly job would
console.log('Demo members ready: Alex Kim (super admin), Jordan Rivera (7/10), Priya Shah (credential earned).');
