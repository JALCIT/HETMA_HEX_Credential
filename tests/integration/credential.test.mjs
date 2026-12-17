import { describe, it, expect, beforeAll } from 'vitest';
import { sql, member, newAdmin, anon, program, complete, credOf, mockState, runHourlyJob, PDF, uuid, BASIC_BADGE } from './helpers.mjs';

let P;
beforeAll(async () => { P = await program(); });
// Runs the hourly job until no Mighty badge is waiting (it updates a few per run).
async function drainBadges() {
  for (let i = 0; i < 60; i++) {
    const [{ n }] = await sql(`select (select count(*) from member_credentials mc join credential_types t on t.id = mc.credential_type_id
                                        where t.badge_id is not null and (mc.badge_desired <> mc.badge_awarded or mc.badge_error is not null))
                                    + (select count(*) from member_designations md join designations d on d.id = md.designation_id
                                        where d.badge_id is not null and (md.badge_desired <> md.badge_awarded or md.badge_error is not null)) as n`);
    if (!n) return;
    await runHourlyJob();
  }
}
const badges = async m => (await mockState()).badges[m.mightyId] || [];
const uploadFor = async (userId, courseId) => (await sql('select id from submissions where user_id = ? and course_id = ? order by submitted_at limit 1', [userId, courseId]))[0].id;
const basicCore = () => P.core('basic');

describe('uploads (honor system)', () => {
  it('requires the attestation', async () => {
    const m = await member();
    expect((await m.upload(basicCore()[0], { attested: false })).data).toMatchObject({ ok: false, error: 'attestation_required' });
  });

  it('validates the course or AVIXA credential and the dates', async () => {
    const m = await member();
    const c = basicCore()[0];
    expect((await m.upload(c, { completion_date: '2099-01-01' })).data).toMatchObject({ error: 'bad_completion_date' });
    expect((await m.upload(c, { expires_on: '2020-01-01' })).data).toMatchObject({ error: 'bad_expiry' });
    expect((await m.upload(uuid())).data).toMatchObject({ error: 'unknown_course' });
    expect((await m.upload({})).data).toMatchObject({ error: 'bad_request' });
    expect((await m.upload({ course_id: c, designation_id: P.designation('CTS') })).data).toMatchObject({ error: 'bad_request' });
    expect((await m.upload({ designation_id: uuid() }, { expires_on: '2099-01-01' })).data).toMatchObject({ error: 'unknown_designation' });
    // AVIXA proof needs an expiry date that hasn't passed.
    expect((await m.upload({ designation_id: P.designation('CTS') })).data).toMatchObject({ error: 'bad_expiry' });
    expect((await m.upload({ designation_id: P.designation('CTS') }, { completion_date: '2020-01-01', expires_on: '2021-01-01' })).data).toMatchObject({ error: 'bad_expiry' });
    const hidden = (await sql('select id from courses where is_active = 0 limit 1'))[0];
    if (hidden) expect((await m.upload(hidden.id)).data).toMatchObject({ error: 'unknown_course' });
  });

  it('checks the file by its first bytes, not its name or claimed type', async () => {
    const m = await member();
    const c = basicCore()[0];
    expect((await m.upload(c, {}, { type: 'text/html', name: 'x.html' })).data).toMatchObject({ error: 'bad_file' });
    const html = Buffer.from(`<html><script>alert(1)</script>${'x'.repeat(300)}</html>`);
    expect((await m.upload(c, {}, { bytes: html })).data).toMatchObject({ error: 'bad_file' });
    expect((await m.upload(c, {}, { type: 'image/png', name: 'c.png' })).data).toMatchObject({ error: 'bad_file' }); // PDF bytes
    expect((await m.upload(c, {}, { bytes: Buffer.from('%PDF') })).data).toMatchObject({ error: 'bad_file' }); // too small
    expect(await sql('select 1 from submissions where user_id = ?', [m.id])).toHaveLength(0);
  });

  it('earns HEx Basic once every core course and 12 elective hours are uploaded, and adds its Mighty badge', async () => {
    const m = await member();
    for (const c of basicCore()) await m.upload(c);
    expect(await credOf(m.id, 'basic')).toBeUndefined(); // electives still missing
    expect(P.types.basic.electives_hours).toBe(12);
    const legrand = P.course('Legrand University – Audio Visual Campus'); // no hours set: adds nothing
    for (const c of [P.course('Math Basics'), P.course('Pro Audio Learning Path – Level 1'), P.course('HDBaseT Master Program'), legrand]) {
      expect((await m.upload(c)).data).toMatchObject({ ok: true, earned: [] }); // 3 + 4.5 + 4 = 11.5 hours
    }
    const basic = (await m.get('/api/me')).data.credentials.find(c => c.key === 'basic').progress;
    expect(basic).toMatchObject({ electivesHours: 11.5, electivesHoursRequired: 12, met: false });
    expect(basic.electives.find(e => e.course_id === legrand)).toMatchObject({ counted: true, hours: null });
    const last = (await m.upload(P.course('AV Fundamentals'))).data; // + 1 hour
    expect(last).toMatchObject({ ok: true, earned: ['basic'] });
    expect(last.badge).toEqual({ ok: true }); // members don't see Mighty's internals
    expect(await credOf(m.id, 'basic')).toMatchObject({ status: 'active', slug: expect.stringMatching(/^[0-9a-f]{24}$/), badge_awarded: 1 });
    expect(await badges(m)).toEqual([BASIC_BADGE]);
  });

  it('a current CTS, CTS-D or CTS-I meets all of HEx Basic; it ends when the proof expires', async () => {
    for (const code of ['CTS', 'CTS-D', 'CTS-I']) {
      const m = await member();
      const r = (await m.upload({ designation_id: P.designation(code) }, { expires_on: '2029-06-30' })).data;
      expect(r).toMatchObject({ ok: true, earned: ['basic'] });
      const basic = (await m.get('/api/me')).data.credentials.find(c => c.key === 'basic');
      expect(basic).toMatchObject({ status: 'active', progress: { granted_by: P.designation(code), met: true } });
      const page = (await anon().get(`/api/public/credentials/${(await credOf(m.id, 'basic')).slug}`)).data;
      expect(page).toMatchObject({ status: 'active', met_by: expect.stringContaining(`AVIXA ${code}`) });
      if (code === 'CTS') {
        await sql("update submissions set completion_date = '2020-01-01', expires_on = '2021-01-01' where user_id = ? and designation_id is not null", [m.id]);
        await m.get('/api/me');
        expect((await credOf(m.id, 'basic')).status).toBe('inactive');
      }
    }
  });

  it('ANP meets all of HEx Networking, once the member has HEx Basic', async () => {
    const m = await member();
    expect((await m.upload({ designation_id: P.designation('ANP') }, { expires_on: '2029-06-30' })).data).toMatchObject({ ok: true, earned: [] });
    const net = (await m.get('/api/me')).data.credentials.find(c => c.key === 'networking').progress;
    expect(net).toMatchObject({ granted_by: P.designation('ANP'), requirementsMet: true, prerequisiteMet: false, met: false });
    expect((await m.upload({ designation_id: P.designation('CTS') }, { expires_on: '2029-06-30' })).data.earned.sort()).toEqual(['basic', 'networking']);
  });

  it('AVIXA credentials put their own Mighty badge on the profile while the proof is current', async () => {
    const sup = await newAdmin('super_admin'), admin = await newAdmin('admin');
    const anp = P.designation('ANP');
    expect((await admin.put(`/api/admin/designations/${anp}`, { badge_id: '515151' })).status).toBe(403);
    expect((await sup.put(`/api/admin/designations/${anp}`, { badge_id: 'x' })).data).toMatchObject({ error: 'invalid' });
    expect((await sup.put(`/api/admin/designations/${anp}`, { badge_id: '515151' })).data).toMatchObject({ ok: true });
    try {
      const m = await member();
      const { submission_id } = (await m.upload({ designation_id: anp }, { expires_on: '2029-06-30' })).data;
      await drainBadges();
      expect(await badges(m)).toEqual([515151]);
      expect((await sup.post(`/api/admin/uploads/${submission_id}/revoke`, { reason: 'Not on AVIXA’s register.' })).data).toMatchObject({ ok: true });
      await drainBadges();
      expect(await badges(m)).toEqual([]);
      const log = (await sql("select action, details from audit_log where target_user = ? and action like 'badge_%' order by id", [m.id])).map(l => [l.action, JSON.parse(l.details).credential]);
      expect(log).toEqual([['badge_added', 'avixa:ANP'], ['badge_removed', 'avixa:ANP']]);
    } finally {
      await sup.put(`/api/admin/designations/${anp}`, { badge_id: null });
    }
  });

  it('CTS-D or CTS-I proof also counts as CTS: its badge too, for as long as that proof is current', async () => {
    const sup = await newAdmin('super_admin');
    const cts = P.designation('CTS'), ctsd = P.designation('CTS-D');
    await sup.put(`/api/admin/designations/${cts}`, { badge_id: '616161' });
    await sup.put(`/api/admin/designations/${ctsd}`, { badge_id: '626262' });
    try {
      const m = await member();
      const { submission_id } = (await m.upload({ designation_id: ctsd }, { expires_on: '2029-06-30' })).data;
      await drainBadges();
      expect((await badges(m)).sort()).toEqual([BASIC_BADGE, 616161, 626262].sort()); // HEx Basic too: CTS-D meets it
      const me = (await m.get('/api/me')).data;
      expect(me.designations.find(d => d.id === cts).implied_by.sort()).toEqual([ctsd, P.designation('CTS-I')].sort());
      expect((await credOf(m.id, 'basic')).status).toBe('active'); // CTS (and CTS-D) meet HEx Basic
      await sup.post(`/api/admin/uploads/${submission_id}/revoke`, { reason: 'Not on AVIXA’s register.' });
      await drainBadges();
      expect(await badges(m)).toEqual([]);
    } finally {
      await sup.put(`/api/admin/designations/${cts}`, { badge_id: null });
      await sup.put(`/api/admin/designations/${ctsd}`, { badge_id: null });
    }
  });

  it('a renewal can be uploaded while the current proof is still valid; either one keeps it current', async () => {
    const m = await member(), admin = await newAdmin();
    const cts = P.designation('CTS');
    const old = (await m.upload({ designation_id: cts }, { expires_on: '2027-01-31' })).data.submission_id;
    const renewal = (await m.upload({ designation_id: cts }, { expires_on: '2030-01-31' })).data;
    expect(renewal).toMatchObject({ ok: true });
    await admin.post(`/api/admin/uploads/${old}/revoke`, { reason: 'Replaced by the renewal.' });
    expect((await credOf(m.id, 'basic')).status).toBe('active');
    // Course certificates that expire can be renewed the same way.
    const course = basicCore()[0];
    expect((await m.upload(course, { expires_on: '2027-01-31' })).data).toMatchObject({ ok: true });
    expect((await m.upload(course, { expires_on: '2029-01-31' })).data).toMatchObject({ ok: true });
  });

  it('admins choose which HEx credentials an AVIXA credential meets; audited; everyone re-checked', async () => {
    const admin = await newAdmin();
    const ctsd = P.designation('CTS-D');
    const m = await member();
    await m.upload({ designation_id: ctsd }, { expires_on: '2029-06-30' });
    expect(await credOf(m.id, 'audio')).toBeUndefined();
    try {
      const r = (await admin.put(`/api/admin/designations/${ctsd}`, { grants: [P.types.basic.id, P.types.audio.id, uuid()] })).data;
      expect(r).toMatchObject({ ok: true, recheck: { changed: expect.any(Number) } });
      expect((await credOf(m.id, 'audio')).status).toBe('active');
      expect((await sql("select count(*) as n from audit_log where action = 'set_avixa_grants' and actor = ?", [admin.id]))[0].n).toBe(1);
    } finally {
      await admin.put(`/api/admin/designations/${ctsd}`, { grants: [P.types.basic.id] });
    }
    expect((await credOf(m.id, 'audio')).status).toBe('inactive');
    expect((await m.put(`/api/admin/designations/${ctsd}`, { grants: [] })).status).toBe(403);
  });

  it('HEx Networking and Audio need HEx Basic first, and shared courses count toward both', async () => {
    const m = await member();
    await complete(m, 'networking', P);
    await complete(m, 'audio', P, { skip: [P.course('Dante Certification Level 2 (3rd Edition)')] }); // already uploaded for Networking
    let me = (await m.get('/api/me')).data;
    const net = me.credentials.find(c => c.key === 'networking').progress;
    expect(net).toMatchObject({ requirementsMet: true, prerequisiteMet: false, met: false });
    expect(await credOf(m.id, 'networking')).toBeUndefined();
    await complete(m, 'basic', P);
    for (const k of ['basic', 'networking', 'audio']) expect(await credOf(m.id, k)).toMatchObject({ status: 'active' });
    // Dante Level 2 is core in both Networking and Audio; it was uploaded once.
    expect(await sql('select count(*) as n from submissions where user_id = ? and course_id = ?', [m.id, P.course('Dante Certification Level 2 (3rd Edition)')])).toEqual([{ n: 1 }]);
    // Losing HEx Basic ends the credentials that build on it.
    const admin = await newAdmin();
    const s = await uploadFor(m.id, basicCore()[0]);
    const rev = (await admin.post(`/api/admin/uploads/${s}/revoke`, { reason: 'Not a real certificate.' })).data;
    expect(rev.ended.sort()).toEqual(['audio', 'basic', 'networking']);
    me = (await m.get('/api/me')).data;
    expect(me.credentials.every(c => c.status === 'inactive')).toBe(true);
  });

  it('a course accepted instead of a core course fills it, but doesn’t also count toward elective hours', async () => {
    const m = await member();
    await complete(m, 'basic', P);
    const nto = P.course('Networking Technology Online'), netplus = P.course('Network+ (N10-009)');
    for (const c of P.core('networking').filter(c => c !== nto)) await m.upload(c);
    await m.upload(netplus); // fills the NTO requirement (accepted instead) …
    let net = (await m.get('/api/me')).data.credentials.find(c => c.key === 'networking').progress;
    expect(net.core.find(c => c.course_id === nto)).toMatchObject({ met: true, satisfied_by: netplus });
    expect(net.electives.find(e => e.course_id === netplus)).toMatchObject({ done: true, counted: false }); // … so its 60 hours aren't electives too
    expect(net.electivesHours).toBeLessThan(12);
    expect(net.met).toBe(false);
    await m.upload(nto); // now NTO fills its own slot and Network+ counts as 60 elective hours
    net = (await m.get('/api/me')).data.credentials.find(c => c.key === 'networking').progress;
    expect(net.electives.find(e => e.course_id === netplus)).toMatchObject({ counted: true, hours: 60 });
    expect(net.met).toBe(true);
    expect((await credOf(m.id, 'networking')).status).toBe('active');
  });

  it('the dashboard shows only the member’s own data and never the staff note on a pause', async () => {
    const a = await member(), b = await member();
    await a.upload(basicCore()[0]);
    const me = (await b.get('/api/me')).data;
    expect(me.submissions).toEqual([]);
    expect(me.credentials.map(c => c.key)).toEqual(['basic', 'networking', 'audio']);
    expect(JSON.stringify(me.courses)).not.toMatch(/notes/);
    const admin = await newAdmin();
    await admin.post(`/api/admin/members/${b.id}/block`, { blocked: true, reason: 'Secret staff note' });
    const after = JSON.stringify((await b.get('/api/me')).data) + JSON.stringify((await b.get('/api/session')).data);
    expect(after).not.toMatch(/Secret staff note|blocked_reason/);
    expect((await b.get('/api/me')).data.profile.upload_blocked).toBe(true);
  });

  it('certificate files open only for their owner and HETMA staff', async () => {
    const owner = await member(), other = await member(), admin = await newAdmin();
    const { submission_id } = (await owner.upload(basicCore()[0])).data;
    const mine = await owner.get(`/api/files/${submission_id}`);
    expect(mine.status).toBe(200);
    expect(mine.headers.get('content-type')).toBe('application/pdf');
    expect(mine.headers.get('x-content-type-options')).toBe('nosniff');
    expect(mine.headers.get('cache-control')).toMatch(/no-store/);
    expect((await other.get(`/api/files/${submission_id}`)).status).toBe(404);
    expect((await anon().get(`/api/files/${submission_id}`)).status).toBe(401);
    expect((await admin.get(`/api/files/${submission_id}`)).status).toBe(200);
  });

  it('blocked members cannot upload', async () => {
    const admin = await newAdmin();
    const m = await member();
    expect((await admin.post(`/api/admin/members/${m.id}/block`, { blocked: true, reason: 'Under review' })).data).toMatchObject({ ok: true });
    expect((await m.upload(basicCore()[0])).data).toMatchObject({ ok: false, error: 'uploads_paused' });
  });

  it('expired uploads stop counting, on the next visit or the hourly job', async () => {
    const m = await member();
    await complete(m, 'basic', P);
    await sql("update submissions set completion_date = '2020-01-01', expires_on = '2021-01-01' where id = ?", [await uploadFor(m.id, basicCore()[0])]);
    await m.get('/api/me');
    expect((await credOf(m.id, 'basic')).status).toBe('inactive');

    const n = await member();
    await complete(n, 'basic', P);
    await sql("update submissions set completion_date = '2020-01-01', expires_on = '2021-01-01' where id = ?", [await uploadFor(n.id, basicCore()[0])]);
    await runHourlyJob();
    expect((await credOf(n.id, 'basic')).status).toBe('inactive');
  });
});

describe('public credential page', () => {
  it('shows name, credential, date and courses for an active credential, and nothing private', async () => {
    const m = await member();
    await complete(m, 'basic', P);
    const { slug } = await credOf(m.id, 'basic');
    const page = (await anon().get(`/api/public/credentials/${slug}`)).data;
    expect(page).toMatchObject({ found: true, status: 'active', credential: 'HEx Basic', name: expect.stringMatching(/^Test Member/) });
    expect(page.core).toHaveLength(basicCore().length);
    expect(page.electives.length).toBeGreaterThan(0);
    expect(JSON.stringify(page)).not.toMatch(/file|mighty_member_id|email|reason|user_id|notes/);
  });
  it('unknown or malformed slugs return not found', async () => {
    expect((await anon().get('/api/public/credentials/abcdefabcdefabcdefabcdef')).data).toEqual({ found: false });
    expect((await anon().get(`/api/public/credentials/${encodeURIComponent("x' or 1=1 --")}`)).data).toEqual({ found: false });
  });
});

describe('admin: verify, revoke, restore', () => {
  it('revoking an upload ends the credential and removes the badge; restoring brings both back; all audited', async () => {
    const admin = await newAdmin();
    const m = await member();
    await complete(m, 'basic', P);
    expect(await badges(m)).toEqual([BASIC_BADGE]);
    const s = await uploadFor(m.id, basicCore()[0]);
    expect((await admin.post(`/api/admin/uploads/${s}/revoke`, { reason: '' })).data).toMatchObject({ error: 'reason_required' });
    const rev = (await admin.post(`/api/admin/uploads/${s}/revoke`, { reason: 'Issuer has no record of this certificate.' })).data;
    expect(rev).toMatchObject({ ok: true, credential_changed: true, ended: ['basic'], badge: { ok: true, actions: [{ credential: 'basic', action: 'badge_removed' }] } });
    expect(await badges(m)).toEqual([]);
    const mine = (await m.get('/api/me')).data.submissions.find(x => x.id === s);
    expect(mine).toMatchObject({ status: 'revoked', revoke_reason: 'Issuer has no record of this certificate.' });
    const res = (await admin.post(`/api/admin/uploads/${s}/restore`)).data;
    expect(res).toMatchObject({ ok: true, earned: ['basic'], badge: { actions: [{ action: 'badge_added' }] } });
    expect(await badges(m)).toEqual([BASIC_BADGE]);
    const log = await sql('select action, actor from audit_log where target_id = ? order by id', [s]);
    expect(log.map(l => l.action)).toEqual(['revoke_upload', 'restore_upload']);
    expect(log.every(l => l.actor === admin.id)).toBe(true);
  });

  it('verifying marks the upload; lists and spot-checks find unchecked uploads, including AVIXA proof', async () => {
    const admin = await newAdmin();
    const m = await member();
    const { submission_id } = (await m.upload(basicCore()[0])).data;
    const proof = (await m.upload({ designation_id: P.designation('ANP') }, { expires_on: '2029-01-01' })).data.submission_id;
    const list = (await admin.get('/api/admin/uploads?filter=unverified&limit=200')).data.rows;
    expect(list.some(r => r.id === submission_id)).toBe(true);
    expect(list.find(r => r.id === proof)).toMatchObject({ designation_code: 'ANP', provider_name: 'AVIXA' });
    expect((await admin.get('/api/admin/uploads/random')).data.row).toBeTruthy();
    expect((await admin.post(`/api/admin/uploads/${submission_id}/verify`)).data).toMatchObject({ ok: true });
    const verified = (await admin.get(`/api/admin/uploads?filter=verified&search=${encodeURIComponent('Test Member')}&limit=200`)).data.rows;
    expect(verified.find(r => r.id === submission_id)).toMatchObject({ member_name: expect.any(String), item_name: expect.any(String), provider_name: expect.any(String) });
  });

  it('admins cannot review their own uploads; super admins can, and it is audited as a self-review', async () => {
    const admin = await newAdmin('admin');
    const own = (await admin.upload(basicCore()[0])).data.submission_id;
    expect((await admin.post(`/api/admin/uploads/${own}/revoke`, { reason: 'test reason' })).data).toMatchObject({ error: 'own_upload' });
    expect((await admin.post(`/api/admin/uploads/${own}/verify`)).data).toMatchObject({ error: 'own_upload' });
    const sup = await newAdmin('super_admin');
    const mine = (await sup.upload(basicCore()[0])).data.submission_id;
    expect((await sup.post(`/api/admin/uploads/${mine}/verify`)).data).toMatchObject({ ok: true });
    expect((await sup.post(`/api/admin/uploads/${mine}/revoke`, { reason: 'Wrong file' })).data).toMatchObject({ ok: true });
    expect((await sup.post(`/api/admin/uploads/${mine}/restore`)).data).toMatchObject({ ok: true });
    const log = await sql('select action, details from audit_log where target_id = ? order by id', [mine]);
    expect(log.map(l => l.action)).toEqual(['verify_upload', 'revoke_upload', 'restore_upload']);
    expect(log.every(l => JSON.parse(l.details).self_review === true)).toBe(true);
  });

  it('pausing uploads needs a reason and can’t target yourself', async () => {
    const admin = await newAdmin();
    const m = await member();
    expect((await admin.post(`/api/admin/members/${m.id}/block`, { blocked: true, reason: '' })).data).toMatchObject({ error: 'reason_required' });
    expect((await admin.post(`/api/admin/members/${admin.id}/block`, { blocked: true, reason: 'x' })).data).toMatchObject({ error: 'self' });
  });

  it('the members list starts with totals: members, active HEx credentials, current AVIXA credentials (CTS includes CTS-D/CTS-I)', async () => {
    const admin = await newAdmin();
    const before = (await admin.get('/api/admin/members')).data.stats;
    const m = await member();
    await complete(m, 'basic', P);
    await m.upload({ designation_id: P.designation('CTS-I') }, { expires_on: '2029-01-31' });
    const after = (await admin.get('/api/admin/members')).data.stats;
    expect(after.members).toBe(before.members + 1);
    expect(after.credentials[P.types.basic.id]).toBe((before.credentials[P.types.basic.id] || 0) + 1);
    expect(after.avixa[P.designation('CTS-I')]).toBe((before.avixa[P.designation('CTS-I')] || 0) + 1);
    expect(after.avixa[P.designation('CTS')]).toBe((before.avixa[P.designation('CTS')] || 0) + 1);
    expect((await m.get('/api/admin/members')).status).toBe(403);
  });

  it('CCNA counts as a HEx Networking elective, or fills Networking Technology Online, whichever leaves more hours', async () => {
    const ccna = P.course('CCNA (200-301)'), nto = P.course('Networking Technology Online');
    expect(P.electives('networking')).toContain(ccna);
    const m = await member();
    await complete(m, 'basic', P);
    for (const c of P.core('networking')) await m.upload(c);
    await m.upload(ccna); // NTO is uploaded, so CCNA's 120 hours are electives
    const net = (await m.get('/api/me')).data.credentials.find(c => c.key === 'networking').progress;
    expect(net.core.find(c => c.course_id === nto)).toMatchObject({ satisfied_by: nto });
    expect(net.electives.find(e => e.course_id === ccna)).toMatchObject({ counted: true, hours: 120 });
    expect(net.met).toBe(true);
  });

  it('the members list shows each credential and badge state; badges can be retried', async () => {
    const admin = await newAdmin();
    const m = await member();
    await complete(m, 'basic', P);
    const r = (await admin.get(`/api/admin/members?search=${m.mightyId}`)).data;
    expect(r.rows).toHaveLength(1);
    expect(r.types.map(t => t.key)).toEqual(['basic', 'networking', 'audio']);
    expect(r.rows[0].credentials).toEqual([expect.objectContaining({ credential_type_id: P.types.basic.id, status: 'active', badge_awarded: true })]);
    expect((await admin.post(`/api/admin/members/${m.id}/sync-badge`)).data).toMatchObject({ ok: true, actions: [] });
  });
});

describe('team', () => {
  it('the last super admin cannot be removed; admins cannot manage the team', async () => {
    const admin = await newAdmin('admin');
    const m = await member();
    expect((await admin.post(`/api/admin/members/${m.id}/role`, { role: 'admin' })).status).toBe(403);
    const saved = await sql("select user_id from staff_roles where role = 'super_admin'");
    await sql("update staff_roles set role = 'admin' where role = 'super_admin'");
    try {
      const sup = await newAdmin('super_admin');
      expect((await sup.post(`/api/admin/members/${sup.id}/role`, { role: null })).data).toMatchObject({ error: 'last_super_admin' });
      expect((await sup.post(`/api/admin/members/${m.id}/role`, { role: 'admin' })).data).toMatchObject({ ok: true });
      expect((await m.get('/api/session')).data.role).toBe('admin');
    } finally {
      for (const s of saved) await sql("update staff_roles set role = 'super_admin' where user_id = ?", [s.user_id]);
    }
  });
});

describe('managing credentials and courses', () => {
  it('moving a course between core and elective re-checks everyone and updates badges; all audited', async () => {
    const admin = await newAdmin('admin');
    const m = await member();
    await complete(m, 'basic', P);
    expect(await badges(m)).toEqual([BASIC_BADGE]);
    // An elective this member hasn't done becomes core: they no longer meet HEx Basic.
    const notDone = P.electives('basic').at(-1);
    const r1 = (await admin.put(`/api/admin/credential-types/${P.types.basic.id}/courses/${notDone}`, { role: 'core' })).data;
    try {
      expect(r1.recheck.changed).toBeGreaterThanOrEqual(1);
      expect((await credOf(m.id, 'basic')).status).toBe('inactive');
      await drainBadges(); // badges beyond the first few catch up on the hourly job
      expect(await badges(m)).toEqual([]);
    } finally {
      expect((await admin.put(`/api/admin/credential-types/${P.types.basic.id}/courses/${notDone}`, { role: 'elective' })).data).toMatchObject({ ok: true });
    }
    expect((await credOf(m.id, 'basic')).status).toBe('active');
    await drainBadges();
    expect(await badges(m)).toEqual([BASIC_BADGE]);
    const log = await sql("select details from audit_log where action = 'set_course_role' and actor = ? order by id", [admin.id]);
    expect(log.map(l => JSON.parse(l.details))).toEqual([
      expect.objectContaining({ course_id: notDone, from: 'elective', to: 'core' }),
      expect.objectContaining({ course_id: notDone, from: 'core', to: 'elective' }),
    ]);
  });

  it('courses accepted instead are only for core courses, are saved and audited, and go when the course stops being core', async () => {
    const admin = await newAdmin();
    const t = P.types.basic.id, core = basicCore()[0], elective = P.electives('basic')[0];
    const alt = P.course('CCNA (200-301)');
    expect((await admin.put(`/api/admin/credential-types/${t}/courses/${elective}/alternatives`, { course_ids: [alt] })).data).toMatchObject({ error: 'not_core' });
    expect((await admin.put(`/api/admin/credential-types/${t}/courses/${core}/alternatives`, { course_ids: [alt, uuid(), core] })).data).toMatchObject({ ok: true });
    expect(await sql('select alt_course_id from core_alternatives where credential_type_id = ? and course_id = ?', [t, core])).toEqual([{ alt_course_id: alt }]);
    expect((await sql("select count(*) as n from audit_log where action = 'set_alternatives' and actor = ?", [admin.id]))[0].n).toBe(1);
    await admin.put(`/api/admin/credential-types/${t}/courses/${core}`, { role: 'elective' });
    expect(await sql('select 1 from core_alternatives where credential_type_id = ? and course_id = ?', [t, core])).toHaveLength(0);
    await admin.put(`/api/admin/credential-types/${t}/courses/${core}`, { role: 'core' });
    await sql('update credential_courses set sort_order = 10 where credential_type_id = ? and course_id = ?', [t, core]);
  });

  it('editing a credential: validated, prerequisite loops refused, badge ID for super admins only', async () => {
    const admin = await newAdmin('admin'), sup = await newAdmin('super_admin');
    const b = P.types.basic, n = P.types.networking;
    const base = t => ({ name: t.name, description: t.description, electives_required: t.electives_required, electives_hours: t.electives_hours, prerequisite_id: t.prerequisite_id, badge_id: t.badge_id });
    expect((await admin.put(`/api/admin/credential-types/${b.id}`, { ...base(b), electives_required: -1 })).data).toMatchObject({ error: 'invalid' });
    expect((await admin.put(`/api/admin/credential-types/${b.id}`, { ...base(b), electives_hours: 'lots' })).data).toMatchObject({ error: 'invalid' });
    expect((await admin.put(`/api/admin/credential-types/${b.id}`, { ...base(b), prerequisite_id: n.id })).data).toMatchObject({ error: 'invalid' }); // Networking already needs Basic
    expect((await admin.put(`/api/admin/credential-types/${n.id}`, { ...base(n), badge_id: '123' })).status).toBe(403);
    expect((await sup.put(`/api/admin/credential-types/${n.id}`, { ...base(n), badge_id: 'abc' })).data).toMatchObject({ error: 'invalid' });
    expect((await admin.put(`/api/admin/credential-types/${b.id}`, { ...base(b), description: 'Updated description.' })).data).toMatchObject({ ok: true, recheck: null });
    await admin.put(`/api/admin/credential-types/${b.id}`, base(b));
  });

  it('each credential has its own Mighty badge once a super admin sets its ID', async () => {
    const sup = await newAdmin('super_admin');
    const m = await member();
    await complete(m, 'basic', P);
    await complete(m, 'networking', P);
    expect(await credOf(m.id, 'networking')).toMatchObject({ status: 'active' });
    expect(await badges(m)).toEqual([BASIC_BADGE]); // Networking has no badge yet
    const n = P.types.networking;
    const r = (await sup.put(`/api/admin/credential-types/${n.id}`, { name: n.name, description: n.description, electives_required: n.electives_required, electives_hours: n.electives_hours, prerequisite_id: n.prerequisite_id, badge_id: '424242' })).data;
    try {
      expect(r).toMatchObject({ ok: true });
      await drainBadges();
      expect((await badges(m)).sort()).toEqual([424242, BASIC_BADGE].sort());
    } finally {
      await sup.put(`/api/admin/credential-types/${n.id}`, { name: n.name, description: n.description, electives_required: n.electives_required, electives_hours: n.electives_hours, prerequisite_id: n.prerequisite_id, badge_id: null });
    }
  });

  it('courses: add with roles and AVIXA coverage; only super admins delete; courses with uploads are hidden instead', async () => {
    const admin = await newAdmin('admin'), sup = await newAdmin('super_admin');
    const provider = (await sql('select id from providers limit 1'))[0].id;
    const body = name => ({ name, provider_id: provider, url: 'https://example.org/course', hours: 2.5, notes: 'staff note',
      roles: { [P.types.audio.id]: 'elective' }, covered_by: [P.designation('CTS-D')] });
    expect((await admin.post('/api/admin/courses', { ...body('Bad'), url: 'javascript:alert(1)' })).data).toMatchObject({ error: 'invalid' });
    expect((await admin.post('/api/admin/courses', { ...body('Bad'), provider_id: uuid() })).data).toMatchObject({ error: 'invalid' });
    const unused = (await admin.post('/api/admin/courses', body(`Unused ${uuid()}`))).data.id;
    const usedName = `Used ${uuid()}`;
    const used = (await admin.post('/api/admin/courses', body(usedName))).data.id;
    expect((await admin.post('/api/admin/courses', body(usedName))).data).toMatchObject({ error: 'duplicate' });
    expect(await sql('select role from credential_courses where course_id = ?', [unused])).toEqual([{ role: 'elective' }]);
    expect(await sql('select designation_id from designation_courses where course_id = ?', [unused])).toEqual([{ designation_id: P.designation('CTS-D') }]);
    // Coverage and roles change from the edit form, audited.
    expect((await admin.put(`/api/admin/courses/${unused}`, { ...body('Renamed course'), roles: { [P.types.audio.id]: null }, covered_by: [] })).data).toMatchObject({ ok: true });
    expect(await sql('select 1 from credential_courses where course_id = ?', [unused])).toHaveLength(0);
    expect((await sql("select action from audit_log where target_id = ? order by id", [unused])).map(l => l.action))
      .toEqual(['insert_courses', 'set_course_role', 'add_coverage', 'update_courses', 'set_course_role', 'remove_coverage']);
    const m = await member();
    expect((await m.upload(used)).data).toMatchObject({ ok: true });
    expect((await admin.del(`/api/admin/courses/${unused}`)).status).toBe(403);
    expect((await sup.del(`/api/admin/courses/${unused}`)).data).toMatchObject({ ok: true, result: 'deleted' });
    expect((await sup.del(`/api/admin/courses/${used}`)).data).toMatchObject({ ok: true, result: 'hidden', uploads: 1 });
    expect((await m.get('/api/me')).data.courses.some(c => c.id === used)).toBe(false);
    expect((await m.upload(used)).data).toMatchObject({ error: 'unknown_course' });
  });

  it('AVIXA coverage is set per course (one, several or none), audited, and re-checks credentials', async () => {
    const admin = await newAdmin();
    const avoip = P.course('AVoIP Foundations');
    const m = await member();
    expect((await m.put(`/api/admin/courses/${avoip}/coverage`, { designation_ids: [] })).status).toBe(403);
    expect((await admin.put(`/api/admin/courses/${uuid()}/coverage`, { designation_ids: [] })).data).toMatchObject({ error: 'not_found' });
    expect((await admin.put(`/api/admin/courses/${avoip}/coverage`, {})).data).toMatchObject({ error: 'invalid' });
    // A member with CTS-D proof gets AVoIP Foundations once CTS-D covers it.
    await complete(m, 'basic', P);
    await complete(m, 'networking', P, { skip: [avoip] });
    await m.upload({ designation_id: P.designation('CTS-D') }, { expires_on: '2029-01-01' });
    expect(await credOf(m.id, 'networking')).toBeUndefined();
    try {
      const r = (await admin.put(`/api/admin/courses/${avoip}/coverage`, { designation_ids: [P.designation('CTS-D'), P.designation('CTS-I'), uuid()] })).data;
      expect(r).toMatchObject({ ok: true, recheck: { changed: expect.any(Number) } });
      expect((await sql('select designation_id from designation_courses where course_id = ? order by designation_id', [avoip])).map(x => x.designation_id).sort())
        .toEqual([P.designation('CTS-D'), P.designation('CTS-I')].sort());
      expect((await credOf(m.id, 'networking')).status).toBe('active');
      expect((await admin.put(`/api/admin/courses/${avoip}/coverage`, { designation_ids: [P.designation('CTS-D'), P.designation('CTS-I')] })).data).toMatchObject({ ok: true, recheck: null }); // no change
      const log = await sql("select action, details from audit_log where actor = ? and action in ('add_coverage', 'remove_coverage')", [admin.id]);
      expect(log).toHaveLength(2);
    } finally {
      await admin.put(`/api/admin/courses/${avoip}/coverage`, { designation_ids: [] });
    }
    expect((await credOf(m.id, 'networking')).status).toBe('inactive');
  });

  it('a higher-level course also counts the lower levels (Q-SYS Two counts One; Dante 3 counts 2 and 1); admins edit it, audited', async () => {
    const l1 = P.course('Q-SYS Level One'), l2 = P.course('Q-SYS Level Two (live, on-site or remote)');
    expect(await sql('select 1 from course_implies where course_id = ? and implied_course_id = ?', [l2, l1])).toHaveLength(1);
    const m = await member();
    await m.upload(l2);
    const rows = me => me.credentials.flatMap(c => [...c.progress.core.map(r => ({ id: r.satisfied_by || r.course_id, ...r })), ...c.progress.electives.map(e => ({ id: e.course_id, ...e }))]);
    let me = (await m.get('/api/me')).data;
    const counted = rows(me).filter(r => r.id === l1);
    expect(counted.length).toBeGreaterThan(0);
    for (const r of counted) expect(r).toMatchObject({ via: 'implied', from: l2 });
    // Chains: Dante Level 3 counts Level 2 (Networking core) and Level 1 (Basic core).
    const d1 = P.course('Dante Certification Level 1 (3rd Edition)'), d2 = P.course('Dante Certification Level 2 (3rd Edition)'), d3 = P.course('Dante Certification Level 3 (3rd Edition)');
    await m.upload(d3);
    me = (await m.get('/api/me')).data;
    expect(me.credentials.find(c => c.key === 'basic').progress.core.find(r => r.satisfied_by === d1 || r.course_id === d1)).toMatchObject({ met: true, via: 'implied', from: d3 });
    expect(me.credentials.find(c => c.key === 'networking').progress.core.find(r => r.satisfied_by === d2 || r.course_id === d2)).toMatchObject({ met: true, via: 'implied', from: d3 });

    // Admins set it on the course form; members can't; it's audited and re-checks everyone.
    const admin = await newAdmin();
    const course = (await sql('select * from courses where id = ?', [l2]))[0];
    const body = implies => ({ name: course.name, provider_id: course.provider_id, url: course.url, hours: course.hours, notes: course.notes, implies });
    expect((await m.put(`/api/admin/courses/${l2}`, body([]))).status).toBe(403);
    try {
      expect((await admin.put(`/api/admin/courses/${l2}`, body([l2, uuid()]))).data).toMatchObject({ ok: true }); // itself and unknown ids are ignored, so this removes Level One
      expect(await sql('select 1 from course_implies where course_id = ?', [l2])).toHaveLength(0);
      me = (await m.get('/api/me')).data;
      expect(rows(me).filter(r => r.id === l1).every(r => !r.done && !r.met)).toBe(true);
      expect((await admin.get('/api/admin/program')).data.implies.some(i => i.course_id === l2)).toBe(false);
    } finally {
      expect((await admin.put(`/api/admin/courses/${l2}`, body([l1]))).data).toMatchObject({ ok: true, recheck: { changed: expect.any(Number) } });
    }
    expect((await admin.get('/api/admin/program')).data.implies).toContainEqual({ course_id: l2, implied_course_id: l1 });
    expect((await sql("select action from audit_log where actor = ? and action in ('add_implies', 'remove_implies') order by id", [admin.id])).map(l => l.action))
      .toEqual(['remove_implies', 'add_implies']);
  });

  it('providers: names are unique; a provider with courses can’t be deleted', async () => {
    const admin = await newAdmin('admin'), sup = await newAdmin('super_admin');
    const name = `Provider ${uuid()}`;
    const p = (await admin.post('/api/admin/providers', { name, website_url: 'https://example.org' })).data.id;
    expect((await admin.post('/api/admin/providers', { name: name.toUpperCase() })).data).toMatchObject({ error: 'duplicate' });
    expect((await admin.post('/api/admin/providers', { name: 'Bad URL', website_url: 'javascript:alert(1)' })).data).toMatchObject({ error: 'invalid' });
    const busy = (await sql('select provider_id from courses limit 1'))[0].provider_id;
    expect((await sup.del(`/api/admin/providers/${busy}`)).data).toMatchObject({ error: 'in_use' });
    expect((await admin.del(`/api/admin/providers/${p}`)).status).toBe(403);
    expect((await sup.del(`/api/admin/providers/${p}`)).data).toMatchObject({ ok: true, result: 'deleted' });
  });

  it('members can’t use the program routes', async () => {
    const m = await member();
    for (const [method, path] of [['GET', '/api/admin/program'], ['PUT', `/api/admin/credential-types/${P.types.basic.id}`],
      ['PUT', `/api/admin/credential-types/${P.types.basic.id}/courses/${basicCore()[0]}`], ['POST', '/api/admin/courses'], ['DELETE', `/api/admin/courses/${basicCore()[0]}`]]) {
      expect((await m.req(method, path, method === 'GET' ? undefined : {})).status).toBe(403);
    }
  });
});

describe('course suggestions', () => {
  it('members suggest a course; it is validated, rate limited and shows on their page', async () => {
    const m = await member();
    const good = { name: `Biamp Tesira Level 1 ${uuid()}`, url: 'https://training.biamp.com/tesira-1', provider: 'Biamp', cost: 'Free',
      credential_type_id: P.types.audio.id, role: 'elective', notes: 'Common DSP on campuses.' };
    expect((await m.post('/api/suggestions', { ...good, name: '' })).data).toMatchObject({ error: 'invalid' });
    expect((await m.post('/api/suggestions', { ...good, url: 'javascript:alert(1)' })).data).toMatchObject({ error: 'invalid' });
    expect((await m.post('/api/suggestions', { ...good, credential_type_id: uuid() })).data).toMatchObject({ error: 'invalid' });
    expect((await anon().post('/api/suggestions', good)).status).toBe(401);
    const r = (await m.post('/api/suggestions', { ...good, role: 'bogus', credential_type_id: null })).data;
    expect(r).toMatchObject({ ok: true });
    expect((await sql('select role, credential_type_id, status from course_suggestions where id = ?', [r.id]))[0]).toEqual({ role: null, credential_type_id: null, status: 'new' });
    expect((await m.get('/api/me')).data.suggestions).toEqual([expect.objectContaining({ id: r.id, status: 'new', name: good.name })]);
    for (let i = 0; i < 9; i++) await m.post('/api/suggestions', good);
    expect((await m.post('/api/suggestions', good)).data).toMatchObject({ error: 'rate_limited' });
    expect((await (await member()).get('/api/me')).data.suggestions).toEqual([]); // only your own
  });

  it('admins add a suggested course (linked and marked added) or decline it with a note the member sees; audited; members can’t review', async () => {
    const m = await member(), admin = await newAdmin();
    const a = (await m.post('/api/suggestions', { name: `Suggested ${uuid()}`, url: 'https://example.org/a', credential_type_id: P.types.audio.id, role: 'elective' })).data.id;
    const b = (await m.post('/api/suggestions', { name: `Suggested ${uuid()}`, url: 'http://example.org/b' })).data.id;
    expect((await m.get('/api/admin/suggestions')).status).toBe(403);
    expect((await m.post(`/api/admin/suggestions/${b}/review`, { status: 'declined' })).status).toBe(403);
    const list = (await admin.get('/api/admin/suggestions?status=new')).data;
    expect(list.rows.map(x => x.id)).toEqual(expect.arrayContaining([a, b]));
    expect(list.counts.new).toBeGreaterThanOrEqual(2);
    // Add: the course is created and the suggestion linked to it.
    const provider = (await sql('select id from providers limit 1'))[0].id;
    const c = (await admin.post('/api/admin/courses', { name: `Added ${uuid()}`, provider_id: provider, url: 'https://example.org/a', hours: 2,
      roles: { [P.types.audio.id]: 'elective' }, suggestion_id: a })).data;
    expect(c).toMatchObject({ ok: true });
    expect((await sql('select status, course_id, reviewed_by from course_suggestions where id = ?', [a]))[0]).toEqual({ status: 'added', course_id: c.id, reviewed_by: admin.id });
    // Decline with a note, then reopen.
    expect((await admin.post(`/api/admin/suggestions/${b}/review`, { status: 'added' })).data).toMatchObject({ error: 'invalid' });
    expect((await admin.post(`/api/admin/suggestions/${uuid()}/review`, { status: 'declined' })).data).toMatchObject({ error: 'not_found' });
    expect((await admin.post(`/api/admin/suggestions/${b}/review`, { status: 'declined', note: 'Already covered by Dante Level 2.' })).data).toMatchObject({ ok: true });
    const mine = (await m.get('/api/me')).data.suggestions;
    expect(mine.find(x => x.id === b)).toMatchObject({ status: 'declined', review_note: 'Already covered by Dante Level 2.' });
    expect(mine.find(x => x.id === a)).toMatchObject({ status: 'added' });
    expect((await admin.post(`/api/admin/suggestions/${b}/review`, { status: 'new' })).data).toMatchObject({ ok: true });
    expect((await sql('select status, review_note from course_suggestions where id = ?', [b]))[0]).toEqual({ status: 'new', review_note: null });
    const log = await sql("select target_id, details from audit_log where actor = ? and action = 'review_suggestion' order by id", [admin.id]);
    expect(log.map(l => [l.target_id, JSON.parse(l.details).status])).toEqual([[a, 'added'], [b, 'declined'], [b, 'new']]);
  });
});

describe('removing course suggestions', () => {
  it('members withdraw their own while under review; admins delete any (audited); others can’t', async () => {
    const m = await member(), other = await member(), admin = await newAdmin();
    const add = async () => (await m.post('/api/suggestions', { name: `Test ${uuid()}`, url: 'https://example.org/t' })).data.id;
    const a = await add(), b = await add();
    expect((await other.del(`/api/suggestions/${a}`)).status).toBe(404); // not theirs
    expect((await other.del(`/api/admin/suggestions/${a}`)).status).toBe(403);
    expect((await m.del(`/api/suggestions/${a}`)).data).toMatchObject({ ok: true });
    expect(await sql('select 1 from course_suggestions where id = ?', [a])).toHaveLength(0);
    await admin.post(`/api/admin/suggestions/${b}/review`, { status: 'declined' });
    expect((await m.del(`/api/suggestions/${b}`)).data).toMatchObject({ error: 'reviewed' });
    expect((await admin.del(`/api/admin/suggestions/${b}`)).data).toMatchObject({ ok: true });
    expect((await admin.del(`/api/admin/suggestions/${b}`)).data).toMatchObject({ error: 'not_found' });
    expect((await m.get('/api/me')).data.suggestions).toEqual([]);
    expect(await sql("select target_id from audit_log where actor = ? and action = 'delete_suggestion'", [admin.id])).toEqual([{ target_id: b }]);
  });
});

describe('directory', () => {
  it('signed-in members see who holds each credential: names only, once per credential, CTS through CTS-D noted', async () => {
    const m = await member();
    await complete(m, 'basic', P);
    await m.upload({ designation_id: P.designation('CTS-D') }, { expires_on: '2029-01-31' });
    const viewer = await member();
    expect((await anon().get('/api/directory')).status).toBe(401);
    const { sections } = (await viewer.get('/api/directory')).data;
    expect(sections.map(s => s.name)).toEqual(['HEx Basic', 'HEx Networking', 'HEx Audio', 'CTS', 'CTS-D', 'CTS-I', 'ANP']);
    const me = (await m.get('/api/me')).data.profile.full_name;
    const find = key => sections.find(s => s.key === key).holders.filter(h => h.name === me);
    expect(find('basic')).toEqual([expect.objectContaining({ name: me, slug: expect.any(String), since: expect.any(String) })]);
    expect(find('CTS-D')).toEqual([{ name: me }]);
    expect(find('CTS')).toEqual([{ name: me, through: 'CTS-D' }]);
    expect(find('ANP')).toEqual([]);
    // Nothing private: no member IDs, user IDs, emails or files.
    expect(JSON.stringify(sections)).not.toMatch(/mighty|user_id|email|file/i);
  });
});

describe('audit log', () => {
  it('lists the latest staff actions with names, for staff only', async () => {
    const admin = await newAdmin();
    const m = await member();
    const s = (await m.upload(basicCore()[0])).data.submission_id;
    await admin.post(`/api/admin/uploads/${s}/verify`);
    const rows = (await admin.get('/api/admin/audit')).data.rows;
    expect(rows.find(r => r.target_id === s)).toMatchObject({ action: 'verify_upload', actor: admin.id, target_name: expect.stringMatching(/^Test Member/) });
    expect((await m.get('/api/admin/audit')).status).toBe(403);
  });
});

describe('robustness', () => {
  it('a broken upload header or empty body is refused cleanly', async () => {
    const m = await member();
    const r = await m.req('PUT', '/api/uploads', new Uint8Array(PDF()), { 'content-type': 'application/pdf', 'x-upload-meta': '%%%' });
    expect(r.data).toMatchObject({ ok: false, error: 'bad_request' });
  });

  it('a badge sync that overlaps a change is flagged for the hourly job instead of trusted', async () => {
    const m = await member();
    await complete(m, 'basic', P);
    const where = 'where user_id = ? and credential_type_id = ?';
    // Simulate a revoke landing while a sync that wanted the badge was talking to Mighty.
    await sql(`update member_credentials set badge_desired = 0 ${where}`, [m.id, P.types.basic.id]);
    await sql(`update member_credentials set badge_awarded = 1, badge_error = 'Credential changed during badge sync; re-checking.' ${where}`, [m.id, P.types.basic.id]);
    await drainBadges();
    expect(await badges(m)).toEqual([]);
    expect(await credOf(m.id, 'basic')).toMatchObject({ badge_awarded: 0, badge_error: null });
    await sql(`update member_credentials set badge_desired = 1 ${where}`, [m.id, P.types.basic.id]);
    await drainBadges();
  });
});
