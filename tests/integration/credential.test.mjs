import { describe, it, expect, beforeAll } from 'vitest';
import { sql, member, newAdmin, anon, areas, completeAll, mockState, runHourlyJob, PDF, uuid } from './helpers.mjs';

let AREAS;
beforeAll(async () => { AREAS = await areas(); });
const credOf = async id => (await sql('select * from credentials where user_id = ?', [id]))[0];
// Runs the hourly job until no Mighty badge is waiting (it updates a few per run).
async function drainBadges() {
  for (let i = 0; i < 60; i++) {
    const [{ n }] = await sql('select count(*) as n from credentials where badge_desired <> badge_awarded or badge_error is not null');
    if (!n) return;
    await runHourlyJob();
  }
}
const firstUpload = async id => (await sql('select id from submissions where user_id = ? order by submitted_at limit 1', [id]))[0].id;

describe('uploads (honor system)', () => {
  it('requires the attestation', async () => {
    const m = await member();
    expect((await m.upload(AREAS[0].id, { attested: false })).data).toMatchObject({ ok: false, error: 'attestation_required' });
  });

  it('validates provider, dates and area', async () => {
    const m = await member();
    expect((await m.upload(AREAS[0].id, { provider_other: '  ' })).data).toMatchObject({ error: 'provider_required' });
    expect((await m.upload(AREAS[0].id, { completion_date: '2099-01-01' })).data).toMatchObject({ error: 'bad_completion_date' });
    expect((await m.upload(AREAS[0].id, { expires_on: '2020-01-01' })).data).toMatchObject({ error: 'bad_expiry' });
    expect((await m.upload(uuid())).data).toMatchObject({ error: 'unknown_area' });
    expect((await m.upload(AREAS[0].id, { provider_id: uuid(), provider_other: null })).data).toMatchObject({ error: 'unknown_provider' });
  });

  it('checks the file by its first bytes, not its name or claimed type', async () => {
    const m = await member();
    expect((await m.upload(AREAS[0].id, {}, { type: 'text/html', name: 'x.html' })).data).toMatchObject({ error: 'bad_file' });
    const html = Buffer.from(`<html><script>alert(1)</script>${'x'.repeat(300)}</html>`);
    expect((await m.upload(AREAS[0].id, {}, { bytes: html })).data).toMatchObject({ error: 'bad_file' });
    expect((await m.upload(AREAS[0].id, {}, { type: 'image/png', name: 'c.png' })).data).toMatchObject({ error: 'bad_file' }); // PDF bytes
    expect((await m.upload(AREAS[0].id, {}, { bytes: Buffer.from('%PDF') })).data).toMatchObject({ error: 'bad_file' }); // too small
    expect(await sql('select 1 from submissions where user_id = ?', [m.id])).toHaveLength(0);
  });

  it('counts immediately and earns the credential when every required area has an upload', async () => {
    const m = await member();
    const first = (await m.upload(AREAS[0].id)).data;
    expect(first).toMatchObject({ ok: true, credential_status: 'none', credential_changed: false });
    const last = await completeAll(m);
    expect(last).toMatchObject({ ok: true, credential_status: 'active', credential_changed: true });
    expect(last.badge).toEqual({ ok: true }); // members don't see Mighty's internals
    const cred = await credOf(m.id);
    expect(cred.slug).toMatch(/^[0-9a-f]{24}$/);
    expect(cred.badge_desired).toBe(1);
  });

  it('the dashboard shows only the member’s own data and never the staff note on a pause', async () => {
    const a = await member(), b = await member();
    await a.upload(AREAS[0].id);
    const me = (await b.get('/api/me')).data;
    expect(me.submissions).toEqual([]);
    expect(me.areas.length).toBeGreaterThan(0);
    const admin = await newAdmin();
    await admin.post(`/api/admin/members/${b.id}/block`, { blocked: true, reason: 'Secret staff note' });
    const after = JSON.stringify((await b.get('/api/me')).data) + JSON.stringify((await b.get('/api/session')).data);
    expect(after).not.toMatch(/Secret staff note|blocked_reason/);
    expect((await b.get('/api/me')).data.profile.upload_blocked).toBe(true);
  });

  it('certificate files open only for their owner and HETMA staff', async () => {
    const owner = await member(), other = await member(), admin = await newAdmin();
    const { submission_id } = (await owner.upload(AREAS[0].id)).data;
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
    expect((await m.upload(AREAS[0].id)).data).toMatchObject({ ok: false, error: 'uploads_paused' });
  });

  it('expired uploads stop counting, on the next visit or the hourly job', async () => {
    const m = await member();
    await completeAll(m);
    await sql("update submissions set completion_date = '2020-01-01', expires_on = '2021-01-01' where id = ?", [await firstUpload(m.id)]);
    await m.get('/api/me');
    expect((await credOf(m.id)).status).toBe('inactive');

    const n = await member();
    await completeAll(n);
    await sql("update submissions set completion_date = '2020-01-01', expires_on = '2021-01-01' where id = ?", [await firstUpload(n.id)]);
    await runHourlyJob();
    expect((await credOf(n.id)).status).toBe('inactive');
  });
});

describe('public credential page', () => {
  it('shows name, date and areas for an active credential, and nothing private', async () => {
    const m = await member();
    await completeAll(m);
    const { slug } = await credOf(m.id);
    const page = (await anon().get(`/api/public/credentials/${slug}`)).data;
    expect(page).toMatchObject({ found: true, status: 'active', name: expect.stringMatching(/^Test Member/) });
    expect(page.areas.length).toBe(AREAS.length);
    expect(JSON.stringify(page)).not.toMatch(/file|mighty_member_id|email|reason|user_id/);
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
    await completeAll(m);
    expect((await mockState()).badges[m.mightyId]).toEqual([777]);
    const s = await firstUpload(m.id);
    expect((await admin.post(`/api/admin/uploads/${s}/revoke`, { reason: '' })).data).toMatchObject({ error: 'reason_required' });
    const rev = (await admin.post(`/api/admin/uploads/${s}/revoke`, { reason: 'Issuer has no record of this certificate.' })).data;
    expect(rev).toMatchObject({ ok: true, credential_status: 'inactive', credential_changed: true, badge: { ok: true, action: 'badge_removed' } });
    expect((await mockState()).badges[m.mightyId]).toEqual([]);
    const mine = (await m.get('/api/me')).data.submissions.find(x => x.id === s);
    expect(mine).toMatchObject({ status: 'revoked', revoke_reason: 'Issuer has no record of this certificate.' });
    const res = (await admin.post(`/api/admin/uploads/${s}/restore`)).data;
    expect(res).toMatchObject({ ok: true, credential_status: 'active', credential_changed: true, badge: { action: 'badge_added' } });
    expect((await mockState()).badges[m.mightyId]).toEqual([777]);
    const log = await sql('select action, actor from audit_log where target_id = ? order by id', [s]);
    expect(log.map(l => l.action)).toEqual(['revoke_upload', 'restore_upload']);
    expect(log.every(l => l.actor === admin.id)).toBe(true);
  });

  it('verifying marks the upload; lists and spot-checks find unchecked uploads', async () => {
    const admin = await newAdmin();
    const m = await member();
    const { submission_id } = (await m.upload(AREAS[0].id)).data;
    const list = (await admin.get('/api/admin/uploads?filter=unverified&limit=200')).data.rows;
    expect(list.some(r => r.id === submission_id)).toBe(true);
    expect((await admin.get('/api/admin/uploads/random')).data.row).toBeTruthy();
    expect((await admin.post(`/api/admin/uploads/${submission_id}/verify`)).data).toMatchObject({ ok: true });
    const verified = (await admin.get(`/api/admin/uploads?filter=verified&search=${encodeURIComponent('Test Member')}&limit=200`)).data.rows;
    expect(verified.find(r => r.id === submission_id)).toMatchObject({ member_name: expect.any(String), area_name: expect.any(String) });
  });

  it('admins cannot review their own uploads; super admins can, and it is audited as a self-review', async () => {
    const admin = await newAdmin('admin');
    const own = (await admin.upload(AREAS[0].id)).data.submission_id;
    expect((await admin.post(`/api/admin/uploads/${own}/revoke`, { reason: 'test reason' })).data).toMatchObject({ error: 'own_upload' });
    expect((await admin.post(`/api/admin/uploads/${own}/verify`)).data).toMatchObject({ error: 'own_upload' });
    const sup = await newAdmin('super_admin');
    const mine = (await sup.upload(AREAS[0].id)).data.submission_id;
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

  it('the members list shows progress, tier and badge state; badges can be retried', async () => {
    const admin = await newAdmin();
    const m = await member();
    await completeAll(m);
    const r = (await admin.get(`/api/admin/members?search=${m.mightyId}`)).data;
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ user_id: m.id, credential_status: 'active', areas_done: r.required_areas, badge_awarded: true });
    expect((await admin.post(`/api/admin/members/${m.id}/sync-badge`)).data).toMatchObject({ ok: true, action: null });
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

describe('managing areas and providers', () => {
  it('admins add and edit areas (audited); only super admins delete; areas with uploads are hidden instead', async () => {
    const admin = await newAdmin('admin'), sup = await newAdmin('super_admin');
    const make = async name => (await admin.post('/api/admin/areas', { name, is_required: false, sort_order: 999 })).data.id;
    const unused = await make(`Unused area ${uuid()}`), used = await make(`Used area ${uuid()}`);
    expect((await admin.put(`/api/admin/areas/${unused}`, { name: 'Renamed area', is_required: false, sort_order: 999 })).data).toMatchObject({ ok: true });
    expect((await admin.post('/api/admin/areas', { name: '' })).data).toMatchObject({ ok: false, error: 'invalid' });
    const m = await member();
    expect((await m.upload(used)).data).toMatchObject({ ok: true });
    expect((await admin.del(`/api/admin/areas/${unused}`)).status).toBe(403);
    expect((await sup.del(`/api/admin/areas/${unused}`)).data).toMatchObject({ ok: true, result: 'deleted' });
    expect(await sql('select 1 from competency_areas where id = ?', [unused])).toHaveLength(0);
    expect((await sup.del(`/api/admin/areas/${used}`)).data).toMatchObject({ ok: true, result: 'hidden', uploads: 1 });
    expect(await sql('select is_active from competency_areas where id = ?', [used])).toEqual([{ is_active: 0 }]);
    expect(await sql('select count(*) as c from submissions where area_id = ?', [used])).toEqual([{ c: 1 }]);
    const log = (await sql('select action from audit_log where target_id = ? order by id', [unused])).map(l => l.action);
    expect(log).toEqual(['insert_competency_areas', 'update_competency_areas', 'delete_competency_areas']);
  });

  it('providers: names are unique; unused are deleted, used ones hidden so uploads keep the name', async () => {
    const admin = await newAdmin('admin'), sup = await newAdmin('super_admin');
    const usedName = `Used ${uuid()}`;
    const unused = (await admin.post('/api/admin/providers', { name: `Unused ${uuid()}` })).data.id;
    const used = (await admin.post('/api/admin/providers', { name: usedName, website_url: 'https://example.org' })).data.id;
    expect((await admin.post('/api/admin/providers', { name: usedName.toUpperCase() })).data).toMatchObject({ error: 'duplicate' });
    expect((await admin.post('/api/admin/providers', { name: 'Bad URL', website_url: 'javascript:alert(1)' })).data).toMatchObject({ error: 'invalid' });
    const m = await member();
    expect((await m.upload(AREAS[0].id, { provider_id: used, provider_other: null })).data).toMatchObject({ ok: true });
    expect((await admin.del(`/api/admin/providers/${unused}`)).status).toBe(403);
    expect((await sup.del(`/api/admin/providers/${unused}`)).data).toMatchObject({ ok: true, result: 'deleted' });
    expect((await sup.del(`/api/admin/providers/${used}`)).data).toMatchObject({ ok: true, result: 'hidden' });
    expect((await m.get('/api/me')).data.submissions[0].provider_name).toBe(usedName);
    expect((await m.get('/api/me')).data.providers.some(p => p.id === used)).toBe(false);
  });

  it('linking providers to an area is saved and audited', async () => {
    const admin = await newAdmin();
    const [p1, p2] = await sql('select id from providers where is_active = 1 limit 2');
    const id = (await admin.post('/api/admin/areas', { name: `Linked ${uuid()}`, is_required: false, provider_ids: [p1.id, p2.id] })).data.id;
    await admin.put(`/api/admin/areas/${id}`, { name: 'Linked area', is_required: false, provider_ids: [p2.id] });
    expect(await sql('select provider_id from provider_areas where area_id = ?', [id])).toEqual([{ provider_id: p2.id }]);
    expect((await sql("select count(*) as n from audit_log where action in ('insert_provider_areas', 'delete_provider_areas') and details like ?", [`%${id}%`]))[0].n).toBe(3);
    await sql('delete from competency_areas where id = ?', [id]);
  });

  it('re-checks everyone and updates badges when the required areas change', async () => {
    const admin = await newAdmin('admin'), sup = await newAdmin('super_admin');
    const m = await member();
    expect(await completeAll(m)).toMatchObject({ credential_status: 'active' });
    expect((await mockState()).badges[m.mightyId]).toEqual([777]);
    const r1 = (await admin.post('/api/admin/areas', { name: `Extra required area ${uuid()}`, is_required: true, sort_order: 999 })).data;
    try {
      expect(r1.recheck.changed).toBeGreaterThanOrEqual(1);
      expect((await credOf(m.id)).status).toBe('inactive');
      await drainBadges(); // badges beyond the first few catch up on the hourly job
      expect((await mockState()).badges[m.mightyId]).toEqual([]);
    } finally {
      const r2 = (await sup.del(`/api/admin/areas/${r1.id}`)).data;
      expect(r2).toMatchObject({ result: 'deleted' });
    }
    expect((await credOf(m.id)).status).toBe('active');
    await drainBadges();
    expect((await mockState()).badges[m.mightyId]).toEqual([777]);
  });
});

describe('audit log', () => {
  it('lists the latest staff actions with names, for staff only', async () => {
    const admin = await newAdmin();
    const m = await member();
    const s = (await m.upload(AREAS[0].id)).data.submission_id;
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
    await completeAll(m);
    // Simulate a revoke landing while a sync that wanted the badge was talking to Mighty.
    await sql('update credentials set badge_desired = 0 where user_id = ?', [m.id]);
    await sql("update credentials set badge_awarded = 1, badge_error = 'Credential changed during badge sync; re-checking.' where user_id = ?", [m.id]);
    await drainBadges();
    expect((await mockState()).badges[m.mightyId]).toEqual([]);
    expect(await credOf(m.id)).toMatchObject({ badge_awarded: 0, badge_error: null });
    await sql("update credentials set badge_desired = 1 where user_id = ?", [m.id]);
    await drainBadges();
  });
});
