// Admin workspace for HETMA staff. Every action here is re-checked by the Worker
// (worker/routes/admin.js); hiding a button is never the only protection.
import { admin, fileUrl } from '../api.js';
import { shell, go } from '../shell.js';
import { esc, icon, toast, openModal, closeModal, busy } from '../lib/dom.js';
import { openFile } from '../lib/open.js';
import { fmtDate } from '../lib/credential.js';

const TABS = [
  ['uploads', 'Uploads'], ['members', 'Members'], ['areas', 'Areas & providers'], ['team', 'Team'], ['audit', 'Audit log'],
];
const TIER = { higher_ed: 'Higher Ed Hub', general: 'General', none: '—' };
const CRED = { active: 'Active', inactive: 'No longer active', none: 'In progress' };
const state = { filter: 'unverified', search: '', memberSearch: '' };
let me = null;

export async function renderAdmin(session, tab) {
  const user = session.user;
  if (!session.role) { go('/me'); return; }
  me = { id: user.id, role: session.role };
  if (!TABS.some(([k]) => k === tab)) tab = 'uploads';
  const main = shell(`
    <div class="admin-head"><h1>Admin</h1><p class="fine">Signed in as ${me.role === 'super_admin' ? 'super admin' : 'admin'}. Uploads already count; this is where HETMA spot-checks, verifies and revokes.</p></div>
    <nav class="tabs" aria-label="Admin sections">${TABS.map(([k, label]) => `<a href="#/admin/${k}" class="${k === tab ? 'active' : ''}" ${k === tab ? 'aria-current="page"' : ''}>${label}</a>`).join('')}</nav>
    <section id="tab" class="tab-body"><p class="loading">Loading…</p></section>`, { user, role: me.role, wide: true });
  const body = main.querySelector('#tab');
  try {
    await ({ uploads, members, areas, team, audit })[tab](body);
  } catch (e) { body.innerHTML = `<div class="notice error">${esc(e.message)}</div>`; }
}

const pill = (cls, text) => `<span class="chip s-${cls}">${esc(text)}</span>`;
const uploadStatus = r => r.status === 'revoked' ? pill('revoked', 'Revoked') : r.verified_at ? pill('verified', 'Verified') : pill('uploaded', 'Not checked');

// ---------------------------------------------------------------- uploads
async function uploads(body) {
  const rows = await admin.uploads({ filter: state.filter, search: state.search });
  const total = rows[0]?.total_count || 0;
  body.innerHTML = `
    <div class="toolbar">
      <div class="seg" role="group" aria-label="Filter uploads">
        ${[['unverified', 'Not checked'], ['verified', 'Verified'], ['revoked', 'Revoked'], ['all', 'All']].map(([k, l]) => `<button type="button" data-filter="${k}" aria-pressed="${state.filter === k}">${l}</button>`).join('')}
      </div>
      <input type="search" id="up-search" placeholder="Search member, area or provider" aria-label="Search uploads" value="${esc(state.search)}">
      <button class="btn primary" type="button" id="spot">${icon('target')}Random spot-check</button>
    </div>
    <p class="fine">${total} upload${total === 1 ? '' : 's'}${total > rows.length ? `, showing the newest ${rows.length}` : ''}.</p>
    ${rows.length ? `<div class="table-wrap"><table class="data">
      <thead><tr><th>Member</th><th>Area</th><th>Provider</th><th>Uploaded</th><th>Status</th><th></th></tr></thead>
      <tbody>${rows.map(r => `<tr>
        <td><b>${esc(r.member_name || 'Unnamed member')}</b><div class="fine">${esc(TIER[r.membership_tier])}${r.upload_blocked ? ' · uploads paused' : ''}</div></td>
        <td>${esc(r.area_name)}</td><td>${esc(r.provider_name || '')}</td>
        <td class="num">${fmtDate(r.submitted_at)}</td><td>${uploadStatus(r)}</td>
        <td><button class="btn small" type="button" data-open="${esc(r.id)}">Review</button></td></tr>`).join('')}</tbody></table></div>`
      : `<div class="empty">No uploads match this filter.</div>`}`;
  body.querySelectorAll('[data-filter]').forEach(b => b.addEventListener('click', () => { state.filter = b.dataset.filter; uploads(body); }));
  let t;
  body.querySelector('#up-search').addEventListener('input', e => { clearTimeout(t); t = setTimeout(() => { state.search = e.target.value; uploads(body).then(() => { const s = body.querySelector('#up-search'); s.focus(); s.setSelectionRange(s.value.length, s.value.length); }); }, 300); });
  body.querySelector('#spot').addEventListener('click', async () => {
    const row = await admin.randomUpload();
    if (!row) return toast('Nothing left to spot-check.');
    reviewUpload(row, () => uploads(body));
  });
  body.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', () => reviewUpload(rows.find(r => r.id === b.dataset.open), () => uploads(body))));
}

function reviewUpload(r, after) {
  const own = r.user_id === me.id;
  const selfReview = own && me.role === 'super_admin';  // admins' own uploads need someone else
  const blockBtn = own ? '' : `<button class="btn link-btn" type="button" id="rv-block">${r.upload_blocked ? 'Resume uploads for this member' : 'Pause uploads for this member'}</button>`;
  const m = openModal(r.area_name, `${r.member_name || 'Unnamed member'} · ${TIER[r.membership_tier]}`, `
    <dl class="dl">
      <dt>Provider</dt><dd>${esc(r.provider_name || '')}</dd>
      <dt>Completed</dt><dd>${fmtDate(r.completion_date)}${r.expires_on ? ` · expires ${fmtDate(r.expires_on)}` : ''}</dd>
      <dt>Uploaded</dt><dd>${fmtDate(r.submitted_at)}, with the member’s statement that it’s genuine</dd>
      <dt>File</dt><dd><span class="mono">${esc(r.file_name)}</span></dd>
      <dt>Status</dt><dd>${uploadStatus(r)}${r.verified_at ? ` on ${fmtDate(r.verified_at)}` : ''}</dd>
      ${r.revoke_reason ? `<dt>Reason</dt><dd>${esc(r.revoke_reason)}</dd>` : ''}
      <dt>Credential</dt><dd>${esc(CRED[r.credential_status] || 'In progress')}</dd>
      <dt>Mighty member</dt><dd>${r.mighty_member_id ? esc(r.mighty_member_id) : '—'}</dd>
    </dl>
    <button class="btn" type="button" id="rv-file">${icon('file')}Open certificate</button>
    ${selfReview ? '<p class="notice">This is your own upload. As a super admin you can review it; the audit log marks it as a self-review.</p>' : ''}
    ${own && !selfReview ? '<p class="notice warn">This is your own upload. Another admin has to review it.</p>' : r.status === 'active' ? `
      <label for="rv-reason">Reason (shown to the member if you revoke)</label>
      <textarea id="rv-reason" maxlength="1000" placeholder="For example: The provider has no record of this certificate."></textarea>
      <p class="form-error" id="rv-error" hidden></p>
      <div class="actions">
        ${blockBtn}
        <button class="btn danger" type="button" id="rv-revoke">Revoke</button>
        ${r.verified_at ? '' : '<button class="btn good" type="button" id="rv-verify">Mark verified</button>'}
      </div>` : `
      <div class="actions">${blockBtn}
      <button class="btn" type="button" id="rv-restore">Restore upload</button></div>`}`, { wide: true });
  const err = msg => { const e = m.querySelector('#rv-error'); if (e) { e.textContent = msg; e.hidden = !msg; } else toast(msg, 'error'); };
  m.querySelector('#rv-file').addEventListener('click', () => openFile(fileUrl(r.id)));
  const finish = async (res, msg) => {
    if (!res.ok) return err(res.message);
    closeModal();
    let note = msg;
    if (res.credential_changed) {
      const s = res.badge || {};
      note += res.credential_status === 'active'
        ? (s.action === 'badge_added' ? ' Credential restored and the Mighty badge was added back.' : ' Credential restored.')
        : (s.action === 'badge_removed' ? ' Their credential is no longer active and the Mighty badge was removed.' : s.ok ? ' Their credential is no longer active.' : ' Their credential is no longer active, but the Mighty badge couldn’t be removed. Retry from the Members tab.');
    }
    toast(note, res.credential_changed && res.credential_status !== 'active' ? 'ok' : 'ok');
    after();
  };
  m.querySelector('#rv-verify')?.addEventListener('click', e => busy(e.currentTarget, async () => finish(await admin.verify(r.id), 'Marked verified.')));
  m.querySelector('#rv-revoke')?.addEventListener('click', e => busy(e.currentTarget, async () => {
    const reason = m.querySelector('#rv-reason').value.trim();
    if (reason.length < 3) return err('Add a reason so the member knows why.');
    finish(await admin.revoke(r.id, reason), 'Upload revoked. The member will see your reason.');
  }));
  m.querySelector('#rv-restore')?.addEventListener('click', e => busy(e.currentTarget, async () => finish(await admin.restore(r.id), 'Upload restored.')));
  m.querySelector('#rv-block')?.addEventListener('click', () => blockMember(r.user_id, r.member_name, r.upload_blocked, after));
}

function blockMember(userId, name, blocked, after) {
  if (blocked) {
    return admin.setBlock(userId, false, null)
      .then(r => { if (!r.ok) return toast(r.message, 'error'); closeModal(); toast(`${name || 'Member'} can upload again.`); after(); });
  }
  const m = openModal('Pause uploads', name || 'Member', `
    <label for="bl-reason">Reason (kept in the audit log)</label><textarea id="bl-reason" maxlength="1000"></textarea>
    <p class="form-error" id="bl-error" hidden></p>
    <div class="actions"><button class="btn ghost" type="button" data-cancel>Cancel</button><button class="btn danger" type="button" id="bl-go">Pause uploads</button></div>`);
  m.querySelector('#bl-go').addEventListener('click', e => busy(e.currentTarget, async () => {
    const r = await admin.setBlock(userId, true, m.querySelector('#bl-reason').value);
    if (!r.ok) { const el = m.querySelector('#bl-error'); el.textContent = r.message; el.hidden = false; return; }
    closeModal(); toast('Uploads paused for this member.'); after();
  }));
}

// ---------------------------------------------------------------- members
async function members(body) {
  const { rows, required_areas: requiredCount } = await admin.members({ search: state.memberSearch });
  const total = rows[0]?.total_count || 0;
  const badge = r => !r.mighty_member_id ? '<span class="fine">No Mighty link</span>'
    : r.badge_error ? `<span class="chip s-revoked" title="${esc(r.badge_error)}">Sync failed</span>`
    : r.badge_desired === r.badge_awarded ? (r.badge_awarded ? pill('verified', 'On profile') : '<span class="fine">—</span>')
    : pill('expired', 'Pending');
  body.innerHTML = `
    <div class="toolbar"><input type="search" id="mb-search" placeholder="Search name or Mighty member ID" aria-label="Search members" value="${esc(state.memberSearch)}"></div>
    <p class="fine">${total} member${total === 1 ? '' : 's'} have signed in. Tier comes from Mighty and refreshes each time they sign in.</p>
    ${rows.length ? `<div class="table-wrap"><table class="data">
      <thead><tr><th>Member</th><th>Tier</th><th>Areas</th><th>Credential</th><th>Mighty badge</th><th></th></tr></thead>
      <tbody>${rows.map(r => `<tr>
        <td><b>${esc(r.full_name || 'Unnamed member')}</b>${r.staff_role ? ` <span class="chip s-none">${r.staff_role === 'super_admin' ? 'Super admin' : 'Admin'}</span>` : ''}
          <div class="fine">${r.mighty_member_id ? `Mighty #${esc(r.mighty_member_id)}` : 'No Mighty link'}${r.last_sign_in_at ? ` · last sign-in ${fmtDate(r.last_sign_in_at)}` : ''}${r.upload_blocked ? ' · <b>uploads paused</b>' : ''}</div></td>
        <td>${esc(TIER[r.membership_tier])}</td>
        <td class="num">${r.areas_done}/${requiredCount}</td>
        <td>${r.credential_status === 'active' ? `<a href="#/c/${esc(r.slug)}">${pill('verified', 'Active')}</a>` : esc(CRED[r.credential_status] || 'In progress')}</td>
        <td>${badge(r)}</td>
        <td class="row-actions">
          ${r.mighty_member_id && (r.badge_error || r.badge_desired !== r.badge_awarded) ? `<button class="btn small" type="button" data-sync="${esc(r.user_id)}">Retry badge</button>` : ''}
          ${r.user_id !== me.id ? `<button class="btn small ghost" type="button" data-block="${esc(r.user_id)}">${r.upload_blocked ? 'Resume uploads' : 'Pause uploads'}</button>` : ''}
        </td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">No members found.</div>'}`;
  let t;
  body.querySelector('#mb-search').addEventListener('input', e => { clearTimeout(t); t = setTimeout(() => { state.memberSearch = e.target.value; members(body).then(() => { const s = body.querySelector('#mb-search'); s.focus(); s.setSelectionRange(s.value.length, s.value.length); }); }, 300); });
  body.querySelectorAll('[data-sync]').forEach(b => b.addEventListener('click', () => busy(b, async () => {
    const r = await admin.syncBadge(b.dataset.sync);
    toast(r.ok ? (r.action === 'badge_added' ? 'Badge added in Mighty.' : r.action === 'badge_removed' ? 'Badge removed in Mighty.' : r.skipped ? 'Mighty badge sync isn’t set up yet.' : 'Badge already up to date.') : (r.message || 'Couldn’t reach Mighty.'), r.ok ? 'ok' : 'error');
    members(body);
  }, 'Syncing…')));
  body.querySelectorAll('[data-block]').forEach(b => b.addEventListener('click', () => {
    const r = rows.find(x => x.user_id === b.dataset.block);
    blockMember(r.user_id, r.full_name, r.upload_blocked, () => members(body));
  }));
}

// ---------------------------------------------------------------- areas & providers
async function areas(body) {
  const { areas: list, providers, links } = await admin.areas();
  const provNames = areaId => links.filter(l => l.area_id === areaId).map(l => providers.find(p => p.id === l.provider_id)?.name).filter(Boolean);
  const areaCount = provId => links.filter(l => l.provider_id === provId && list.some(a => a.id === l.area_id && a.is_active)).length;
  const required = list.filter(a => a.is_active && a.is_required).length;
  body.innerHTML = `
    <div class="toolbar"><button class="btn primary" type="button" id="area-new">${icon('plus')}Add area</button></div>
    <p class="fine">Members need an upload in every <b>required, active</b> area to earn the credential (currently <b>${required}</b>). After any change here, everyone’s credential is re-checked and Mighty badges are updated. Every change is in the audit log.</p>
    <div class="table-wrap"><table class="data">
      <thead><tr><th>Area</th><th>Providers</th><th>Required</th><th>Active</th><th></th></tr></thead>
      <tbody>${list.map(a => `<tr class="${a.is_active ? '' : 'muted'}">
        <td><b>${esc(a.name)}</b><div class="fine">${esc(a.description || '')}</div></td>
        <td class="fine">${esc(provNames(a.id).join(', ') || 'Any provider')}</td>
        <td>${a.is_required ? 'Yes' : 'Optional'}</td><td>${a.is_active ? 'Yes' : 'Hidden'}</td>
        <td><button class="btn small" type="button" data-edit="${esc(a.id)}">Edit</button></td></tr>`).join('') || '<tr><td colspan="5" class="fine">No areas yet.</td></tr>'}</tbody></table></div>

    <h2 class="section-title">Providers</h2>
    <div class="toolbar"><button class="btn" type="button" id="prov-new">${icon('plus')}Add provider</button></div>
    <div class="table-wrap"><table class="data">
      <thead><tr><th>Provider</th><th>Website</th><th>Linked areas</th><th>Active</th><th></th></tr></thead>
      <tbody>${providers.map(p => `<tr class="${p.is_active ? '' : 'muted'}">
        <td><b>${esc(p.name)}</b></td><td class="fine">${p.website_url ? esc(p.website_url) : '—'}</td>
        <td>${areaCount(p.id)}</td><td>${p.is_active ? 'Yes' : 'Hidden'}</td>
        <td><button class="btn small" type="button" data-prov="${esc(p.id)}">Edit</button></td></tr>`).join('') || '<tr><td colspan="5" class="fine">No providers yet.</td></tr>'}</tbody></table></div>`;
  const reload = () => areas(body);
  body.querySelector('#area-new').addEventListener('click', () => editArea(null, providers, links, reload));
  body.querySelector('#prov-new').addEventListener('click', () => editProvider(null, reload));
  body.querySelectorAll('[data-edit]').forEach(b => b.addEventListener('click', () => editArea(list.find(a => a.id === b.dataset.edit), providers, links, reload)));
  body.querySelectorAll('[data-prov]').forEach(b => b.addEventListener('click', () => editProvider(providers.find(p => p.id === b.dataset.prov), reload)));
}

// The server re-checks everyone's credential after any change to the list of areas
// and updates Mighty badges (up to a few right away; the rest within the hour).
function recheckNote(rc) {
  if (!rc || !rc.changed) return '';
  const who = `${rc.changed} member${rc.changed === 1 ? '’s' : 's’'} credential changed`;
  return rc.badges_waiting ? ` ${who}; ${rc.badges_waiting} Mighty badge update${rc.badges_waiting === 1 ? '' : 's'} will finish within the hour.` : ` ${who} and Mighty badges were updated.`;
}

function editArea(a, providers, links, after) {
  const chosen = new Set(a ? links.filter(l => l.area_id === a.id).map(l => l.provider_id) : []);
  const sup = me.role === 'super_admin';
  const m = openModal(a ? `Edit ${a.name}` : 'Add competency area', '', `
    <form id="area-form" class="form" novalidate>
      <label for="ar-name">Name</label><input id="ar-name" name="name" maxlength="120" required value="${esc(a?.name || '')}">
      <label for="ar-desc">Description</label><textarea id="ar-desc" name="description" maxlength="1000">${esc(a?.description || '')}</textarea>
      <label for="ar-order">Position in the list</label><input id="ar-order" name="order" type="number" value="${esc(a?.sort_order ?? 100)}">
      <p class="fine">Lower numbers appear first (for example 10, 20, 30).</p>
      <label class="check"><input type="checkbox" name="required" ${!a || a.is_required ? 'checked' : ''}> Required for the credential</label>
      <label class="check"><input type="checkbox" name="active" ${!a || a.is_active ? 'checked' : ''}> Active (shown to members)</label>
      <fieldset><legend>Approved providers for this area</legend><div class="checks">
        ${providers.filter(p => p.is_active || chosen.has(p.id)).map(p => `<label class="check"><input type="checkbox" name="prov" value="${esc(p.id)}" ${chosen.has(p.id) ? 'checked' : ''}> ${esc(p.name)}${p.is_active ? '' : ' (hidden)'}</label>`).join('')}
      </div><p class="fine">Leave all unchecked to allow any listed provider. Members can always pick “Other”.</p></fieldset>
      <p class="form-error" id="ar-error" hidden></p>
      <div class="actions">
        ${a && sup ? '<button type="button" class="btn danger" id="ar-delete">Delete area</button>' : ''}
        <button type="button" class="btn ghost" data-cancel>Cancel</button><button type="submit" class="btn primary">Save</button></div>
    </form>`, { wide: true });
  const form = m.querySelector('#area-form');
  const showErr = msg => { const el = form.querySelector('#ar-error'); el.textContent = msg; el.hidden = !msg; };
  form.addEventListener('submit', e => {
    e.preventDefault();
    busy(form.querySelector('button[type=submit]'), async () => {
      const values = { name: form.name.value.trim(), description: form.description.value.trim() || null, sort_order: Number(form.order.value) || 0, is_required: form.required.checked, is_active: form.active.checked };
      values.provider_ids = [...form.querySelectorAll('input[name=prov]:checked')].map(i => i.value);
      try {
        const r = a ? await admin.updateArea(a.id, values) : await admin.createArea(values);
        if (!r.ok) return showErr(r.message);
        closeModal(); toast('Saved.' + recheckNote(r.recheck)); after();
      } catch (err) { showErr(err.message); }
    });
  });
  form.querySelector('#ar-delete')?.addEventListener('click', ev => {
    const btn = ev.currentTarget;
    if (btn.dataset.confirm !== '1') {
      btn.dataset.confirm = '1'; btn.textContent = 'Click again to delete';
      return showErr(`Delete “${a.name}”? If members have already uploaded certificates for it, it will be hidden instead, so their records and files are kept.`);
    }
    busy(btn, async () => {
      let r;
      try { r = await admin.deleteArea(a.id); } catch (err) { return showErr(err.message); }
      if (!r.ok) return showErr(r.message);
      const note = recheckNote(r.recheck);
      closeModal();
      toast((r.result === 'deleted' ? `${a.name} was deleted.` : `${a.name} has uploads, so it was hidden instead of deleted. It no longer counts toward the credential.`) + note);
      after();
    }, 'Deleting…');
  });
}

function editProvider(p, after) {
  const sup = me.role === 'super_admin';
  const m = openModal(p ? `Edit ${p.name}` : 'Add provider', p ? '' : 'Then link it to areas from each area’s Edit screen.', `
    <form id="pv-form" class="form" novalidate><label for="pv-name">Provider name</label><input id="pv-name" name="name" maxlength="120" required value="${esc(p?.name || '')}">
    <label for="pv-url">Website (optional)</label><input id="pv-url" name="url" type="url" placeholder="https://" value="${esc(p?.website_url || '')}">
    ${p ? `<label class="check"><input type="checkbox" name="active" ${p.is_active ? 'checked' : ''}> Active (members can pick it)</label>` : ''}
    <p class="form-error" id="pv-error" hidden></p>
    <div class="actions">
      ${p && sup ? '<button type="button" class="btn danger" id="pv-delete">Delete provider</button>' : ''}
      <button type="button" class="btn ghost" data-cancel>Cancel</button><button type="submit" class="btn primary">${p ? 'Save' : 'Add'}</button></div></form>`);
  const form = m.querySelector('#pv-form');
  const showErr = msg => { const el = form.querySelector('#pv-error'); el.textContent = msg; el.hidden = !msg; };
  form.addEventListener('submit', e => {
    e.preventDefault();
    busy(form.querySelector('button[type=submit]'), async () => {
      const values = { name: form.name.value.trim(), website_url: form.url.value.trim() || null };
      try {
        const r = p ? await admin.updateProvider(p.id, { ...values, is_active: form.active.checked }) : await admin.createProvider(values);
        if (!r.ok) return showErr(r.message);
        closeModal(); toast(p ? 'Saved.' : 'Provider added.'); after();
      } catch (err) { showErr(err.message); }
    });
  });
  form.querySelector('#pv-delete')?.addEventListener('click', ev => {
    const btn = ev.currentTarget;
    if (btn.dataset.confirm !== '1') {
      btn.dataset.confirm = '1'; btn.textContent = 'Click again to delete';
      return showErr(`Delete “${p.name}”? If members have uploaded certificates from it, it will be hidden instead, so their records keep the provider’s name.`);
    }
    busy(btn, async () => {
      let r;
      try { r = await admin.deleteProvider(p.id); } catch (err) { return showErr(err.message); }
      if (!r.ok) return showErr(r.message);
      closeModal();
      toast(r.result === 'deleted' ? `${p.name} was deleted.` : `${p.name} has uploads, so it was hidden instead of deleted.`);
      after();
    }, 'Deleting…');
  });
}

// ---------------------------------------------------------------- team
async function team(body) {
  const staff = (await admin.members({ search: '', limit: 200 })).rows.filter(x => x.staff_role);
  const isSuper = me.role === 'super_admin';
  body.innerHTML = `
    <p class="fine">Admins review uploads and manage areas. Super admins can also manage this team. People must sign in to this site once before you can add them.</p>
    ${isSuper ? `<div class="toolbar"><input type="search" id="tm-search" placeholder="Find a member to add" aria-label="Find a member"><div id="tm-results" class="results"></div></div>` : ''}
    <div class="table-wrap"><table class="data"><thead><tr><th>Name</th><th>Role</th><th></th></tr></thead><tbody>
      ${staff.map(s => `<tr><td><b>${esc(s.full_name || 'Unnamed')}</b><div class="fine">${s.mighty_member_id ? `Mighty #${esc(s.mighty_member_id)}` : 'No Mighty link'}</div></td>
        <td>${isSuper ? `<select data-role="${esc(s.user_id)}" aria-label="Role for ${esc(s.full_name)}"><option value="admin" ${s.staff_role === 'admin' ? 'selected' : ''}>Admin</option><option value="super_admin" ${s.staff_role === 'super_admin' ? 'selected' : ''}>Super admin</option></select>` : esc(s.staff_role === 'super_admin' ? 'Super admin' : 'Admin')}</td>
        <td>${isSuper ? `<button class="btn small ghost" type="button" data-remove="${esc(s.user_id)}">Remove</button>` : ''}</td></tr>`).join('')}
    </tbody></table></div>`;
  if (!isSuper) return;
  const set = async (uid, role) => {
    const r = await admin.setRole(uid, role).catch(e => ({ ok: false, message: e.message }));
    toast(r.ok ? 'Team updated.' : r.message, r.ok ? 'ok' : 'error'); team(body);
  };
  body.querySelectorAll('[data-role]').forEach(s => s.addEventListener('change', () => set(s.dataset.role, s.value)));
  body.querySelectorAll('[data-remove]').forEach(b => b.addEventListener('click', () => set(b.dataset.remove, null)));
  let t;
  body.querySelector('#tm-search').addEventListener('input', e => {
    clearTimeout(t);
    t = setTimeout(async () => {
      const term = e.target.value.trim();
      const box = body.querySelector('#tm-results');
      if (term.length < 2) { box.innerHTML = ''; return; }
      const found = (await admin.members({ search: term, limit: 8 })).rows.filter(x => !x.staff_role);
      box.innerHTML = found.length ? found.map(f => `<div class="result"><span><b>${esc(f.full_name || 'Unnamed')}</b> <span class="fine">${f.mighty_member_id ? `Mighty #${esc(f.mighty_member_id)}` : ''} · ${esc(TIER[f.membership_tier])}</span></span><button class="btn small" type="button" data-add="${esc(f.user_id)}">Make admin</button></div>`).join('') : '<p class="fine">No matching members who aren’t already on the team.</p>';
      box.querySelectorAll('[data-add]').forEach(b => b.addEventListener('click', () => set(b.dataset.add, 'admin')));
    }, 300);
  });
}

// ---------------------------------------------------------------- audit
const ACTION = {
  verify_upload: 'Verified an upload', revoke_upload: 'Revoked an upload', restore_upload: 'Restored an upload',
  block_uploads: 'Paused uploads', unblock_uploads: 'Resumed uploads', set_role: 'Changed a team role',
  credential_earned: 'Credential earned', credential_ended: 'Credential no longer active', account_created: 'Account created (first sign-in)',
  badge_added: 'Mighty badge added', badge_removed: 'Mighty badge removed', badge_sync_failed: 'Mighty badge sync failed',
  tier_lookup_failed: 'Couldn’t read membership tier from Mighty', bootstrap_super_admin: 'First super admin set',
  signin_token_exchange_failed: 'A sign-in was refused by Mighty',
  insert_competency_areas: 'Added an area', update_competency_areas: 'Edited an area', delete_competency_areas: 'Deleted an area',
  insert_providers: 'Added a provider', update_providers: 'Edited a provider', delete_providers: 'Deleted a provider',
  insert_provider_areas: 'Linked a provider to an area', delete_provider_areas: 'Unlinked a provider from an area',
};
async function audit(body) {
  const rows = await admin.audit();
  const who = (id, name) => !id ? 'System' : esc(name || 'Unknown');
  const FIELD = { name: 'name', description: 'description', sort_order: 'position', is_required: 'required', is_active: 'active', website_url: 'website' };
  const detail = r => typeof r.details?.name === 'string' ? esc(r.details.name)
    : r.action.startsWith('update_') ? esc(Object.keys(r.details || {}).map(k => FIELD[k] || k).join(', '))
    : r.details?.reason ? `“${esc(r.details.reason)}”` : r.action === 'set_role' ? `${esc(r.details?.from || 'none')} → ${esc(r.details?.to || 'none')}` : r.target_type && r.target_type !== 'system' && r.target_type !== 'submission' && r.target_type !== 'profile' && r.target_type !== 'credential' ? esc(Object.keys(r.details || {}).join(', ')) : '';
  body.innerHTML = `<p class="fine">The latest 150 entries. Every staff action and every change to areas or providers is recorded.</p>
    <div class="table-wrap"><table class="data"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Member</th><th>Details</th></tr></thead><tbody>
    ${rows.map(r => `<tr><td class="num">${new Date(r.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td>
      <td>${who(r.actor, r.actor_name)}</td><td>${esc(ACTION[r.action] || r.action.replace(/_/g, ' '))}</td><td>${r.target_user ? who(r.target_user, r.target_name) : ''}</td><td class="fine">${detail(r)}</td></tr>`).join('')}
    </tbody></table></div>`;
}
