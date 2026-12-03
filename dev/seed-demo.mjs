// Demo members for local development (needs the local stack's test hooks):
//   Alex Kim (1004)       super admin (BOOTSTRAP_MIGHTY_ID in .dev.vars)
//   Jordan Rivera (1001)  Higher Ed Hub, holds AVIXA ANP; HEx Basic needs only AV Associate (then Networking follows via ANP)
//   Priya Shah (1002)     General, HEx Basic earned (badge on), HEx Networking and Audio started
//   Sam Newmember (1003)  no account yet (first sign-in creates it)
import { randomUUID } from 'node:crypto';
import { APP, signIn } from './signin.mjs';

const hook = (path, init) => fetch(`${APP}/__test/${path}`, { method: 'POST', ...init, headers: { 'x-test-hook': '1', ...(init?.headers || {}) } }).then(async r => { if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`); return r.json(); });
export const sql = (query, params = []) => hook('sql', { body: JSON.stringify({ sql: query, params }), headers: { 'content-type': 'application/json' } }).then(r => r.rows);
const PDF = name => Buffer.from(`%PDF-1.4\n% ${name}\n${'0'.repeat(200)}\n%%EOF\n`);
const day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

async function addUpload(userId, { course = null, designation = null, daysAgo = 10, expires = null }) {
  const id = randomUUID(), key = `${userId}/${randomUUID()}.pdf`;
  const when = new Date(Date.now() - daysAgo * 864e5);
  await hook(`file?key=${encodeURIComponent(key)}`, { body: PDF(key), headers: { 'content-type': 'application/pdf' } });
  await sql(`insert into submissions (id, user_id, course_id, designation_id, completion_date, expires_on, file_key, file_name, file_type, file_size, attested_at, submitted_at)
             values (?, ?, ?, ?, ?, ?, ?, 'certificate.pdf', 'application/pdf', 220, ?, ?)`,
    [id, userId, course, designation, when.toISOString().slice(0, 10), expires, key, when.toISOString(), when.toISOString()]);
}

for (const id of [1004, 1001, 1002]) await signIn(id);
const users = Object.fromEntries((await sql('select mighty_member_id, id from users')).map(u => [u.mighty_member_id, u.id]));
const courses = Object.fromEntries((await sql('select c.id, c.name from courses c')).map(c => [c.name, c.id]));
const desig = Object.fromEntries((await sql('select id, code from designations')).map(d => [d.code, d.id]));
const c = name => { if (!courses[name]) throw new Error(`no course ${name}`); return courses[name]; };

const basicCore = ['AV Associate', 'Dante Certification Level 1 (3rd Edition)', 'CTS 1: AV Technology', 'Quick Start: Onboarding the AV Industry',
  'Audio Essentials | Core Curriculum', 'Video Essentials | Core Curriculum', 'Networking Essentials | Core Curriculum', 'AV Certification Level 1'];

// Jordan: holds AVIXA ANP (meets all of HEx Networking once Basic is done, and covers
// Netgear AV Certification Level 1). Electives: 4 + 16 hours. Still needs AV Associate.
await addUpload(users['1001'], { designation: desig.ANP, daysAgo: 200, expires: day(600) });
for (const [i, n] of basicCore.slice(1).filter(n => n !== 'AV Certification Level 1').entries()) await addUpload(users['1001'], { course: c(n), daysAgo: 40 - i });
for (const n of ['HDBaseT Master Program', 'Q-SYS Level One']) await addUpload(users['1001'], { course: c(n), daysAgo: 12 });

// Priya: HEx Basic earned; started Networking and Audio (Dante Level 2 counts toward both).
for (const [i, n] of basicCore.entries()) await addUpload(users['1002'], { course: c(n), daysAgo: 90 - i });
for (const n of ['Q-SYS Level One', 'Math Basics', 'Microsoft Teams Rooms Fundamentals', 'OSHA 10 – Construction']) await addUpload(users['1002'], { course: c(n), daysAgo: 60 });
for (const n of ['Dante Certification Level 2 (3rd Edition)', 'Networking Technology Online', 'AV Certification Level 2']) await addUpload(users['1002'], { course: c(n), daysAgo: 20 });

await hook('cron'); // credentials + Mighty badges catch up, as the hourly job would
console.log('Demo members ready: Alex Kim (super admin), Jordan Rivera (holds ANP; HEx Basic needs AV Associate), Priya Shah (HEx Basic earned).');
