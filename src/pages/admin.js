// Admin workspace for HETMA staff. Every action here is re-checked by the Worker
// (worker/routes/admin.js); hiding a button is never the only protection.
import { admin, fileUrl } from '../api.js';
import { shell, go } from '../shell.js';
import { esc, icon, toast, openModal, closeModal, busy, safeUrl } from '../lib/dom.js';
import { openFile } from '../lib/open.js';
import { fmtDate, badgeSrc, avixaBadgeSrc } from '../lib/credential.js';

const TABS = [
  ['uploads', 'Uploads'], ['members', 'Members'], ['credentials', 'Credentials'], ['courses', 'Courses & providers'], ['suggestions', 'Suggestions'], ['team', 'Team'], ['audit', 'Audit log'],
];
const TIER = { higher_ed: 'Higher Ed Hub', general: 'General', none: '—' };
const state = { filter: 'unverified', search: '', memberSearch: '', courseSearch: '', suggestFilter: 'new' };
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
    await ({ uploads, members, credentials, courses, suggestions, team, audit })[tab](body);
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
      <input type="search" id="up-search" placeholder="Search member, course or provider" aria-label="Search uploads" value="${esc(state.search)}">
      <button class="btn primary" type="button" id="spot">${icon('target')}Random spot-check</button>
    </div>
    <p class="fine">${total} upload${total === 1 ? '' : 's'}${total > rows.length ? `, showing the newest ${rows.length}` : ''}.</p>
    ${rows.length ? `<div class="table-wrap"><table class="data">
      <thead><tr><th>Member</th><th>Certificate for</th><th>Provider</th><th>Uploaded</th><th>Status</th><th></th></tr></thead>
      <tbody>${rows.map(r => `<tr>
        <td><b>${esc(r.member_name || 'Unnamed member')}</b><div class="fine">${esc(TIER[r.membership_tier])}${r.upload_blocked ? ' · uploads paused' : ''}</div></td>
        <td>${r.designation_code ? `<b>AVIXA ${esc(r.designation_code)}</b>` : esc(r.item_name)}</td><td>${esc(r.provider_name || '')}</td>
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
  const m = openModal(r.designation_code ? `AVIXA ${r.designation_code}` : r.item_name, `${r.member_name || 'Unnamed member'} · ${TIER[r.membership_tier]}`, `
    <dl class="dl">
      <dt>Certificate for</dt><dd>${r.designation_code ? `AVIXA credential: ${esc(r.item_name)}` : `${esc(r.item_name)} course`}</dd>
      <dt>Provider</dt><dd>${esc(r.provider_name || '')}</dd>
      <dt>Completed</dt><dd>${fmtDate(r.completion_date)}${r.expires_on ? ` · expires ${fmtDate(r.expires_on)}` : ''}</dd>
      <dt>Uploaded</dt><dd>${fmtDate(r.submitted_at)}, with the member’s statement that it’s genuine</dd>
      <dt>File</dt><dd><span class="mono">${esc(r.file_name)}</span></dd>
      <dt>Status</dt><dd>${uploadStatus(r)}${r.verified_at ? ` on ${fmtDate(r.verified_at)}` : ''}</dd>
      ${r.revoke_reason ? `<dt>Reason</dt><dd>${esc(r.revoke_reason)}</dd>` : ''}
      <dt>Credentials held</dt><dd>${esc(r.credentials_held || 'None yet')}</dd>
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
      const n = k => typeName(k);
      if (res.ended?.length) note += ` No longer active: ${res.ended.map(n).join(', ')}.`;
      if (res.earned?.length) note += ` Restored: ${res.earned.map(n).join(', ')}.`;
      if (res.badge && !res.badge.ok) note += ' The Mighty badge couldn’t be updated; retry from the Members tab.';
      else if (res.badge?.actions?.length) note += ' Mighty badges updated.';
    }
    toast(note);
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

// Credential names by key, for messages (filled whenever the program or members load).
const names = {};
const typeName = k => names[k] || `HEx ${k.charAt(0).toUpperCase()}${k.slice(1)}`;

// ---------------------------------------------------------------- members
async function members(body) {
  const { rows, types, designations = [], stats } = await admin.members({ search: state.memberSearch });
  types.forEach(t => { names[t.key] = t.name; });
  const total = rows[0]?.total_count || 0;
  const credCell = r => types.map(t => {
    const c = r.credentials.find(x => x.credential_type_id === t.id);
    if (!c || c.status === 'none') return '';
    return c.status === 'active' ? `<a href="#/c/${esc(c.slug)}">${pill('verified', t.name)}</a>` : pill('expired', `${t.name}: ended`);
  }).concat((r.avixa || []).filter(a => a.badge_desired).map(a => pill('uploaded', `AVIXA ${designations.find(d => d.id === a.designation_id)?.code || ''}`)))
    .filter(Boolean).join(' ') || '<span class="fine">None yet</span>';
  const withBadge = r => [...r.credentials.filter(c => types.find(t => t.id === c.credential_type_id)?.badge_id),
    ...(r.avixa || []).filter(a => designations.find(d => d.id === a.designation_id)?.badge_id)];
  const badge = r => {
    const list = withBadge(r);
    if (!r.mighty_member_id) return '<span class="fine">No Mighty link</span>';
    const err = list.find(c => c.badge_error);
    if (err) return `<span class="chip s-revoked" title="${esc(err.badge_error)}">Sync failed</span>`;
    if (list.some(c => c.badge_desired !== c.badge_awarded)) return pill('expired', 'Pending');
    const on = list.filter(c => c.badge_awarded).length;
    return on ? pill('verified', `${on} on profile`) : '<span class="fine">—</span>';
  };
  const needsSync = r => r.mighty_member_id && withBadge(r).some(c => c.badge_error || c.badge_desired !== c.badge_awarded);
  const statCols = stats ? [['Members', stats.members, 'Everyone who has signed in'],
    ...types.map(t => [t.name, stats.credentials[t.id] || 0, `Members with an active ${t.name}`]),
    ...designations.map(d => [d.code, stats.avixa[d.id] || 0, d.code === 'CTS' ? 'Members with current CTS proof (including through CTS-D or CTS-I)' : `Members with current ${d.code} proof`])] : [];
  body.innerHTML = `
    ${statCols.length ? `<div class="table-wrap stats-wrap"><table class="data stats" aria-label="Totals">
      <thead><tr>${statCols.map(([l, , tip]) => `<th scope="col" title="${esc(tip)}">${esc(l)}</th>`).join('')}</tr></thead>
      <tbody><tr>${statCols.map(([l, n]) => `<td class="num" data-label="${esc(l)}">${n}</td>`).join('')}</tr></tbody></table></div>
    <p class="fine">HEx totals count active credentials; AVIXA totals count members whose proof is current. These cover everyone, whatever the search.</p>` : ''}
    <div class="toolbar"><input type="search" id="mb-search" placeholder="Search name or Mighty member ID" aria-label="Search members" value="${esc(state.memberSearch)}"></div>
    <p class="fine">${total} member${total === 1 ? '' : 's'} have signed in. Tier comes from Mighty and refreshes each time they sign in.</p>
    ${rows.length ? `<div class="table-wrap"><table class="data">
      <thead><tr><th>Member</th><th>Tier</th><th>Uploads</th><th>Credentials</th><th>Mighty badges</th><th></th></tr></thead>
      <tbody>${rows.map(r => `<tr>
        <td><b>${esc(r.full_name || 'Unnamed member')}</b>${r.staff_role ? ` <span class="chip s-none">${r.staff_role === 'super_admin' ? 'Super admin' : 'Admin'}</span>` : ''}
          <div class="fine">${r.mighty_member_id ? `Mighty #${esc(r.mighty_member_id)}` : 'No Mighty link'}${r.last_sign_in_at ? ` · last sign-in ${fmtDate(r.last_sign_in_at)}` : ''}${r.upload_blocked ? ' · <b>uploads paused</b>' : ''}</div></td>
        <td>${esc(TIER[r.membership_tier])}</td>
        <td class="num">${r.uploads_total}</td>
        <td><div class="chips">${credCell(r)}</div></td>
        <td>${badge(r)}</td>
        <td class="row-actions">
          ${needsSync(r) ? `<button class="btn small" type="button" data-sync="${esc(r.user_id)}">Retry badges</button>` : ''}
          ${r.user_id !== me.id ? `<button class="btn small ghost" type="button" data-block="${esc(r.user_id)}">${r.upload_blocked ? 'Resume uploads' : 'Pause uploads'}</button>` : ''}
        </td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">No members found.</div>'}`;
  let t;
  body.querySelector('#mb-search').addEventListener('input', e => { clearTimeout(t); t = setTimeout(() => { state.memberSearch = e.target.value; members(body).then(() => { const s = body.querySelector('#mb-search'); s.focus(); s.setSelectionRange(s.value.length, s.value.length); }); }, 300); });
  body.querySelectorAll('[data-sync]').forEach(b => b.addEventListener('click', () => busy(b, async () => {
    const r = await admin.syncBadge(b.dataset.sync);
    toast(r.ok ? (r.skipped === 'not_configured' ? 'Mighty badge sync isn’t set up yet.' : r.actions?.length ? 'Mighty badges updated.' : 'Badges already up to date.') : (r.message || 'Couldn’t reach Mighty.'), r.ok ? 'ok' : 'error');
    members(body);
  }, 'Syncing…')));
  body.querySelectorAll('[data-block]').forEach(b => b.addEventListener('click', () => {
    const r = rows.find(x => x.user_id === b.dataset.block);
    blockMember(r.user_id, r.full_name, r.upload_blocked, () => members(body));
  }));
}

// ---------------------------------------------------------------- program helpers
// The server re-checks everyone's credentials after any change that affects them and
// updates Mighty badges (up to a few right away; the rest within the hour).
function recheckNote(rc) {
  if (!rc || !rc.changed) return '';
  const who = `${rc.changed} member${rc.changed === 1 ? '’s' : 's’'} credentials changed`;
  return rc.badges_waiting ? ` ${who}; ${rc.badges_waiting} Mighty badge update${rc.badges_waiting === 1 ? '' : 's'} will finish within the hour.` : ` ${who} and Mighty badges were updated.`;
}
function indexProgram(p) {
  p.types.forEach(t => { names[t.key] = t.name; });
  const course = Object.fromEntries(p.courses.map(c => [c.id, c]));
  const provider = Object.fromEntries(p.providers.map(x => [x.id, x]));
  const desig = Object.fromEntries(p.designations.map(d => [d.id, d]));
  const coveredBy = id => p.coverage.filter(c => c.course_id === id).map(c => desig[c.designation_id]?.code).filter(Boolean);
  const altsOf = (t, id) => p.alternatives.filter(a => a.credential_type_id === t && a.course_id === id).map(a => a.alt_course_id);
  const courseLabel = id => { const c = course[id]; return c ? `${c.name} (${provider[c.provider_id]?.name || '?'})` : 'Unknown course'; };
  return { course, provider, desig, coveredBy, altsOf, courseLabel };
}
const hrs = h => `${Number(h)} hr${Number(h) === 1 ? '' : 's'}`;
const avixaChips = codes => codes.map(c => `<span class="chip s-uploaded">${esc(c)}</span>`).join(' ');
// Clickable AVIXA cell: shows which AVIXA credentials cover the course; click to change.
const avixaCell = (ix, courseId) => {
  const codes = ix.coveredBy(courseId);
  return `<button type="button" class="avixa-cell" data-avixa="${esc(courseId)}" aria-label="AVIXA credentials that cover ${esc(ix.course[courseId]?.name || 'this course')}: ${esc(codes.join(', ') || 'none')}. Change">
    ${codes.length ? avixaChips(codes) : '<span class="fine">None</span>'}<span class="avixa-edit">${icon('edit')}</span></button>`;
};
function wireCoverage(body, p, ix, after) {
  body.querySelectorAll('[data-avixa]').forEach(b => b.addEventListener('click', () => editCoverage(p, ix, b.dataset.avixa, after)));
}
function editCoverage(p, ix, courseId, after) {
  const c = ix.course[courseId];
  const covered = new Set(p.coverage.filter(x => x.course_id === courseId).map(x => x.designation_id));
  const usedIn = p.links.filter(l => l.course_id === courseId).map(l => p.types.find(t => t.id === l.credential_type_id)?.name).filter(Boolean);
  const m = openModal('AVIXA credentials that cover this course', c.name, `
    <form id="cv-form" class="form" novalidate>
      <p class="fine">Members who upload proof of a ticked AVIXA credential get credit for <b>${esc(c.name)}</b> without a separate certificate${usedIn.length ? `, in ${esc(usedIn.join(', '))}` : ''}. Tick one, several or none.</p>
      <div class="checks one-col">${p.designations.map(d => `<label class="check"><input type="checkbox" name="cover" value="${esc(d.id)}" ${covered.has(d.id) ? 'checked' : ''}> <b>${esc(d.code)}</b> <span class="fine">${esc(d.name)}</span></label>`).join('')}</div>
      <p class="form-error" id="cv-error" hidden></p>
      <div class="actions"><button type="button" class="btn ghost" data-cancel>Cancel</button><button type="submit" class="btn primary">Save</button></div>
    </form>`);
  const form = m.querySelector('#cv-form');
  form.addEventListener('submit', e => {
    e.preventDefault();
    busy(form.querySelector('button[type=submit]'), async () => {
      const ids = [...form.querySelectorAll('input[name=cover]:checked')].map(i => i.value);
      const r = await admin.setCoverage(courseId, ids).catch(err => ({ ok: false, message: err.message }));
      if (!r.ok) { const el = form.querySelector('#cv-error'); el.textContent = r.message; el.hidden = false; return; }
      const codes = p.designations.filter(d => ids.includes(d.id)).map(d => d.code);
      closeModal(); toast(`${c.name}: ${codes.length ? `covered by ${codes.join(', ')}` : 'no AVIXA coverage'}.${recheckNote(r.recheck)}`); after();
    });
  });
}

// ---------------------------------------------------------------- credentials
async function credentials(body) {
  const p = await admin.program();
  const ix = indexProgram(p);
  const isSuper = me.role === 'super_admin';
  body.innerHTML = `
    ${avixaCard(p, ix, isSuper)}
    <p class="fine">Each credential needs every <b>core</b> course plus its <b>elective hours</b> (or a set number of elective courses). Use <b>Move</b> to switch a course between core and elective or take it out. A core course can list other courses <b>accepted instead</b>. Click a course’s <b>AVIXA</b> cell to choose which AVIXA credentials cover it (this applies everywhere the course is used). After any change, everyone’s credentials are re-checked and Mighty badges are updated. Every change is in the audit log.</p>
    ${p.types.map(t => typeCard(t, p, ix, isSuper)).join('')}`;
  const reload = () => credentials(body);
  wireCoverage(body, p, ix, reload);
  body.querySelectorAll('[data-edit-desig]').forEach(b => b.addEventListener('click', () => editDesignation(p, p.designations.find(d => d.id === b.dataset.editDesig), reload)));
  body.querySelectorAll('[data-edit-type]').forEach(b => b.addEventListener('click', () => editType(p.types.find(t => t.id === b.dataset.editType), p.types, reload)));
  body.querySelectorAll('select[data-move]').forEach(sel => sel.addEventListener('change', async () => {
    const [typeId, courseId] = sel.dataset.move.split('|');
    const role = sel.value || null;
    body.querySelectorAll('select[data-move]').forEach(x => { x.disabled = true; });
    const r = await admin.setCourseRole(typeId, courseId, role).catch(e => ({ ok: false, message: e.message }));
    if (!r.ok) toast(r.message, 'error');
    else toast((role ? `Moved to ${role}.` : 'Removed from this credential.') + recheckNote(r.recheck));
    reload();
  }));
  body.querySelectorAll('[data-alts]').forEach(b => b.addEventListener('click', () => {
    const [typeId, courseId] = b.dataset.alts.split('|');
    editAlternatives(p, ix, p.types.find(t => t.id === typeId), courseId, reload);
  }));
  body.querySelectorAll('form[data-add]').forEach(f => f.addEventListener('submit', e => {
    e.preventDefault();
    const btn = f.querySelector('button');
    busy(btn, async () => {
      if (!f.course.value) return toast('Pick a course to add.', 'error');
      const r = await admin.setCourseRole(f.dataset.add, f.course.value, f.role.value).catch(err => ({ ok: false, message: err.message }));
      if (!r.ok) return toast(r.message, 'error');
      toast(`Added as ${f.role.value}.${recheckNote(r.recheck)}`); reload();
    }, 'Adding…');
  }));
}

function typeCard(t, p, ix, isSuper) {
  const links = p.links.filter(l => l.credential_type_id === t.id && ix.course[l.course_id]);
  const core = links.filter(l => l.role === 'core'), electives = links.filter(l => l.role === 'elective');
  const activeElectives = electives.filter(l => ix.course[l.course_id].is_active).length;
  const poolHours = electives.filter(l => ix.course[l.course_id].is_active).reduce((n, l) => n + (Number(ix.course[l.course_id].hours) || 0), 0);
  const noHours = electives.filter(l => ix.course[l.course_id].is_active && !ix.course[l.course_id].hours).length;
  const need = [t.electives_hours ? `<b>${hrs(t.electives_hours)}</b> of electives` : '', t.electives_required ? `<b>${t.electives_required}</b> of ${activeElectives} elective courses` : ''].filter(Boolean).join(' and ') || 'no electives';
  const meets = p.grants.filter(g => g.credential_type_id === t.id).map(g => ix.desig[g.designation_id]?.code).filter(Boolean);
  const prereq = p.types.find(x => x.id === t.prerequisite_id);
  const inThis = new Set(links.map(l => l.course_id));
  const addable = p.courses.filter(c => c.is_active && !inThis.has(c.id));
  const moveSel = l => `<select data-move="${esc(t.id)}|${esc(l.course_id)}" aria-label="Move ${esc(ix.course[l.course_id].name)}">
      <option value="core" ${l.role === 'core' ? 'selected' : ''}>Core</option><option value="elective" ${l.role === 'elective' ? 'selected' : ''}>Elective</option><option value="">Remove</option></select>`;
  const nameCell = l => { const c = ix.course[l.course_id]; return `<b>${esc(c.name)}</b>${c.is_active ? '' : ' <span class="chip s-none">Hidden</span>'}<div class="fine">${esc(ix.provider[c.provider_id]?.name || '')}${c.hours ? ` · ${hrs(c.hours)}` : l.role === 'elective' ? ' · <span class="chip s-expired">No hours set</span>' : ''}</div>`; };
  return `<section class="card type-card">
    <div class="type-head"><div><h2 class="block-title type-name">${badgeSrc(t.key) ? `<img class="badge-sm" src="${esc(badgeSrc(t.key))}" alt="" width="44" height="44">` : ''}${esc(t.name)}</h2><p class="fine">${esc(t.description || '')}</p>
      <p class="fine"><b>${core.length}</b> core · ${need} needed${meets.length ? ` · or a current AVIXA <b>${esc(meets.join(' / '))}</b>` : ''}${prereq ? ` · requires <b>${esc(prereq.name)}</b>` : ''} · Mighty badge ${t.badge_id ? `<span class="mono">${esc(t.badge_id)}</span>` : '<b>not set</b>'}</p></div>
      <button class="btn small" type="button" data-edit-type="${esc(t.id)}">${icon('edit')}Edit</button></div>
    ${activeElectives < t.electives_required ? `<div class="notice warn">${icon('info')}<span>Only ${activeElectives} electives are available but ${t.electives_required} are needed, so no one can earn ${esc(t.name)} through courses. Add electives or lower the number needed.</span></div>` : ''}
    ${t.electives_hours && poolHours < t.electives_hours ? `<div class="notice warn">${icon('info')}<span>The electives with hours set add up to ${hrs(poolHours)}, less than the ${hrs(t.electives_hours)} needed, so no one can earn ${esc(t.name)} through courses. Set hours on more electives (Courses tab) or lower the hours needed.</span></div>` : ''}
    ${t.electives_hours && noHours ? `<div class="notice">${icon('info')}<span>${noHours} elective${noHours === 1 ? ' has' : 's have'} no hours set, so ${noHours === 1 ? 'it doesn’t' : 'they don’t'} add elective hours yet. Set hours on the Courses tab.</span></div>` : ''}
    ${!t.badge_id ? `<div class="notice">${icon('info')}<span>No Mighty badge yet. Create a badge in Mighty, then ${isSuper ? 'add its ID with Edit' : 'ask a super admin to add its ID'}.</span></div>` : ''}
    <h3 class="sub">Core courses</h3>
    <div class="table-wrap"><table class="data"><thead><tr><th>Course</th><th>Also accepted instead</th><th>AVIXA</th><th>Move</th></tr></thead><tbody>
      ${core.map(l => `<tr class="${ix.course[l.course_id].is_active ? '' : 'muted'}"><td>${l.label ? `<span class="eyebrow">${esc(l.label)}</span>` : ''}${nameCell(l)}</td>
        <td class="fine">${esc(ix.altsOf(t.id, l.course_id).map(ix.courseLabel).join(', ') || '—')}<div><button class="link-btn small-link" type="button" data-alts="${esc(t.id)}|${esc(l.course_id)}">Edit</button></div></td>
        <td>${avixaCell(ix, l.course_id)}</td><td>${moveSel(l)}</td></tr>`).join('') || '<tr><td colspan="4" class="fine">No core courses.</td></tr>'}
    </tbody></table></div>
    <h3 class="sub">Electives</h3>
    <div class="table-wrap"><table class="data"><thead><tr><th>Course</th><th>AVIXA</th><th>Move</th></tr></thead><tbody>
      ${electives.map(l => `<tr class="${ix.course[l.course_id].is_active ? '' : 'muted'}"><td>${nameCell(l)}</td><td>${avixaCell(ix, l.course_id)}</td><td>${moveSel(l)}</td></tr>`).join('') || '<tr><td colspan="3" class="fine">No electives.</td></tr>'}
    </tbody></table></div>
    <form class="toolbar add-row" data-add="${esc(t.id)}">
      <select name="course" aria-label="Course to add to ${esc(t.name)}"><option value="">Add a course to ${esc(t.name)}…</option>${addable.map(c => `<option value="${esc(c.id)}">${esc(ix.courseLabel(c.id))}</option>`).join('')}</select>
      <select name="role" aria-label="As"><option value="elective">as an elective</option><option value="core">as a core course</option></select>
      <button class="btn" type="submit">${icon('plus')}Add</button>
    </form>
  </section>`;
}

function avixaCard(p, ix, isSuper) {
  return `<section class="card type-card">
    <div class="type-head"><div><h2 class="block-title">AVIXA credentials</h2>
      <p class="fine">A member who uploads current proof of an AVIXA credential gets every HEx credential it <b>meets</b> (prerequisites still apply) and its Mighty badge while the proof is current. Per-course coverage is the AVIXA column below.</p></div></div>
    <div class="table-wrap"><table class="data"><thead><tr><th>AVIXA credential</th><th>Meets all of</th><th>Mighty badge</th><th></th></tr></thead><tbody>
      ${p.designations.map(d => {
        const meets = p.grants.filter(g => g.designation_id === d.id).map(g => p.types.find(t => t.id === g.credential_type_id)?.name).filter(Boolean);
        return `<tr><td><span class="avixa-name">${avixaBadgeSrc(d.code) ? `<img class="badge-sm" src="${esc(avixaBadgeSrc(d.code))}" alt="" width="36" height="36">` : ''}<span><b>${esc(d.code)}</b><div class="fine">${esc(d.name)}</div></span></span></td>
          <td>${meets.length ? meets.map(n => pill('verified', n)).join(' ') : '<span class="fine">—</span>'}</td>
          <td>${d.badge_id ? `<span class="mono">${esc(d.badge_id)}</span>` : '<span class="fine">Not set</span>'}</td>
          <td><button class="btn small" type="button" data-edit-desig="${esc(d.id)}">${icon('edit')}Edit</button></td></tr>`;
      }).join('')}
    </tbody></table></div>
  </section>`;
}

function editDesignation(p, d, after) {
  const isSuper = me.role === 'super_admin';
  const grants = new Set(p.grants.filter(g => g.designation_id === d.id).map(g => g.credential_type_id));
  const m = openModal(`AVIXA ${d.code}`, d.name, `
    <form id="dg-form" class="form" novalidate>
      <fieldset><legend>Meets every requirement of</legend><div class="checks one-col">
        ${p.types.map(t => `<label class="check"><input type="checkbox" name="grant" value="${esc(t.id)}" ${grants.has(t.id) ? 'checked' : ''}> ${esc(t.name)}</label>`).join('')}
      </div><p class="fine">A member with current ${esc(d.code)} proof earns the ticked credentials without courses (once they have any prerequisite).</p></fieldset>
      <label for="dg-badge">Mighty badge ID</label><input id="dg-badge" name="badge" inputmode="numeric" value="${esc(d.badge_id || '')}" ${isSuper ? '' : 'disabled'} placeholder="e.g. 25900001">
      <p class="fine">${isSuper ? 'Members with current proof get this badge on their community profile; it’s removed if the proof is revoked or expires.' : 'Only super admins can change the badge.'}</p>
      <p class="form-error" id="dg-error" hidden></p>
      <div class="actions"><button type="button" class="btn ghost" data-cancel>Cancel</button><button type="submit" class="btn primary">Save</button></div>
    </form>`);
  const form = m.querySelector('#dg-form');
  form.addEventListener('submit', e => {
    e.preventDefault();
    busy(form.querySelector('button[type=submit]'), async () => {
      const values = { grants: [...form.querySelectorAll('input[name=grant]:checked')].map(i => i.value) };
      if (isSuper) values.badge_id = form.badge.value.trim() || null;
      const r = await admin.updateDesignation(d.id, values).catch(err => ({ ok: false, message: err.message }));
      if (!r.ok) { const el = form.querySelector('#dg-error'); el.textContent = r.message; el.hidden = false; return; }
      closeModal(); toast('Saved.' + recheckNote(r.recheck)); after();
    });
  });
}

function editType(t, types, after) {
  const isSuper = me.role === 'super_admin';
  const m = openModal(`Edit ${t.name}`, '', `
    <form id="ty-form" class="form" novalidate>
      <label for="ty-name">Name</label><input id="ty-name" name="name" maxlength="80" required value="${esc(t.name)}">
      <label for="ty-desc">Description (shown to members and on credential pages)</label><textarea id="ty-desc" name="description" maxlength="1000">${esc(t.description || '')}</textarea>
      <div class="row2">
        <div><label for="ty-hours">Elective hours needed</label><input id="ty-hours" name="hours" type="number" min="0" max="500" step="0.25" value="${esc(t.electives_hours ?? '')}"></div>
        <div><label for="ty-el">Elective courses needed</label><input id="ty-el" name="electives" type="number" min="0" max="50" value="${esc(t.electives_required)}"></div>
      </div>
      <p class="fine">Members need both: at least the hours and at least the number of courses. Use 0 courses to go by hours only, or leave hours blank to go by courses only.</p>
      <div class="row2">
        <div><label for="ty-pre">Requires first</label><select id="ty-pre" name="prereq"><option value="">Nothing</option>${types.filter(x => x.id !== t.id).map(x => `<option value="${esc(x.id)}" ${x.id === t.prerequisite_id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div>
      </div>
      <label for="ty-badge">Mighty badge ID</label><input id="ty-badge" name="badge" inputmode="numeric" value="${esc(t.badge_id || '')}" ${isSuper ? '' : 'disabled'} placeholder="e.g. 25410134">
      <p class="fine">${isSuper ? 'The number of the badge in Mighty (Admin → Badges). Members who hold this credential get the new badge within the hour; a badge already on profiles under an old ID stays there until you remove it in Mighty.' : 'Only super admins can change the badge.'}</p>
      <p class="form-error" id="ty-error" hidden></p>
      <div class="actions"><button type="button" class="btn ghost" data-cancel>Cancel</button><button type="submit" class="btn primary">Save</button></div>
    </form>`);
  const form = m.querySelector('#ty-form');
  const showErr = msg => { const el = form.querySelector('#ty-error'); el.textContent = msg; el.hidden = !msg; };
  form.addEventListener('submit', e => {
    e.preventDefault();
    busy(form.querySelector('button[type=submit]'), async () => {
      try {
        const r = await admin.updateType(t.id, { name: form.name.value.trim(), description: form.description.value.trim() || null, electives_required: Number(form.electives.value), electives_hours: form.hours.value === '' ? null : Number(form.hours.value), prerequisite_id: form.prereq.value || null, badge_id: isSuper ? form.badge.value.trim() || null : t.badge_id });
        if (!r.ok) return showErr(r.message);
        closeModal(); toast('Saved.' + recheckNote(r.recheck)); after();
      } catch (err) { showErr(err.message); }
    });
  });
}

function editAlternatives(p, ix, t, courseId, after) {
  const chosen = new Set(ix.altsOf(t.id, courseId));
  const others = p.courses.filter(c => c.id !== courseId && (c.is_active || chosen.has(c.id)));
  const m = openModal(`Accepted instead of ${ix.course[courseId].name}`, `${t.name}: a member can fill this core requirement with any one of these courses instead.`, `
    <form id="alt-form" class="form" novalidate>
      <input type="search" id="alt-filter" placeholder="Filter courses" aria-label="Filter courses">
      <div class="checks one-col" id="alt-list">${others.map(c => `<label class="check" data-name="${esc(ix.courseLabel(c.id).toLowerCase())}"><input type="checkbox" name="alt" value="${esc(c.id)}" ${chosen.has(c.id) ? 'checked' : ''}> ${esc(ix.courseLabel(c.id))}</label>`).join('')}</div>
      <p class="fine">A course used to fill this requirement doesn’t also count as an elective in ${esc(t.name)}.</p>
      <p class="form-error" id="alt-error" hidden></p>
      <div class="actions"><button type="button" class="btn ghost" data-cancel>Cancel</button><button type="submit" class="btn primary">Save</button></div>
    </form>`, { wide: true });
  const form = m.querySelector('#alt-form');
  form.querySelector('#alt-filter').addEventListener('input', e => { const q = e.target.value.trim().toLowerCase(); form.querySelectorAll('#alt-list label').forEach(l => { l.hidden = q && !l.dataset.name.includes(q); }); });
  form.addEventListener('submit', e => {
    e.preventDefault();
    busy(form.querySelector('button[type=submit]'), async () => {
      const ids = [...form.querySelectorAll('input[name=alt]:checked')].map(i => i.value);
      const r = await admin.setAlternatives(t.id, courseId, ids).catch(err => ({ ok: false, message: err.message }));
      if (!r.ok) { const el = form.querySelector('#alt-error'); el.textContent = r.message; el.hidden = false; return; }
      closeModal(); toast('Saved.' + recheckNote(r.recheck)); after();
    });
  });
}

// ---------------------------------------------------------------- courses & providers
async function courses(body) {
  const p = await admin.program();
  const ix = indexProgram(p);
  const q = (state.courseSearch || '').toLowerCase();
  const list = p.courses.filter(c => !q || ix.courseLabel(c.id).toLowerCase().includes(q));
  const usedIn = id => p.links.filter(l => l.course_id === id).map(l => `${p.types.find(t => t.id === l.credential_type_id)?.name.replace(/^HEx\s+/, '')} · ${l.role}`);
  const courseCount = pid => p.courses.filter(c => c.provider_id === pid).length;
  const alsoCounts = id => (p.implies || []).filter(x => x.course_id === id).map(x => p.courses.find(c => c.id === x.implied_course_id)?.name).filter(Boolean).join(', ');
  body.innerHTML = `
    <div class="toolbar"><input type="search" id="co-search" placeholder="Search courses or providers" aria-label="Search courses" value="${esc(state.courseSearch || '')}">
      <button class="btn primary" type="button" id="co-new">${icon('plus')}Add course</button></div>
    <p class="fine">${p.courses.length} courses. Click a course’s <b>Covered by</b> cell to choose the AVIXA credentials that cover it: members who upload proof of one of them get credit for that course. Members can only upload certificates for active courses.</p>
    <div class="table-wrap"><table class="data">
      <thead><tr><th>Course</th><th>Used in</th><th>Covered by</th><th>Uploads</th><th></th></tr></thead>
      <tbody>${list.map(c => { const link = safeUrl(c.url); return `<tr class="${c.is_active ? '' : 'muted'}">
        <td><b>${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${esc(c.name)}</a>` : esc(c.name)}</b>${c.is_active ? '' : ' <span class="chip s-none">Hidden</span>'}
          <div class="fine">${esc(ix.provider[c.provider_id]?.name || '')}${c.hours ? ` · ${hrs(c.hours)}` : ''}${c.notes ? ` · ${esc(c.notes)}` : ''}</div>${alsoCounts(c.id) ? `<div class="fine">Also counts as: ${esc(alsoCounts(c.id))}</div>` : ''}</td>
        <td class="fine">${esc(usedIn(c.id).join(', ') || '—')}</td>
        <td>${avixaCell(ix, c.id)}</td>
        <td class="num">${p.uploads[c.id] || 0}</td>
        <td><button class="btn small" type="button" data-course="${esc(c.id)}">Edit</button></td></tr>`; }).join('') || '<tr><td colspan="5" class="fine">No courses match.</td></tr>'}</tbody></table></div>

    <h2 class="section-title">Providers</h2>
    <div class="toolbar"><button class="btn" type="button" id="prov-new">${icon('plus')}Add provider</button></div>
    <div class="table-wrap"><table class="data">
      <thead><tr><th>Provider</th><th>Website</th><th>Courses</th><th></th></tr></thead>
      <tbody>${p.providers.map(x => `<tr>
        <td><b>${esc(x.name)}</b></td><td class="fine">${x.website_url ? esc(x.website_url) : '—'}</td><td class="num">${courseCount(x.id)}</td>
        <td><button class="btn small" type="button" data-prov="${esc(x.id)}">Edit</button></td></tr>`).join('') || '<tr><td colspan="4" class="fine">No providers yet.</td></tr>'}</tbody></table></div>`;
  const reload = () => courses(body);
  let t;
  body.querySelector('#co-search').addEventListener('input', e => { clearTimeout(t); t = setTimeout(() => { state.courseSearch = e.target.value; courses(body).then(() => { const s = body.querySelector('#co-search'); s.focus(); s.setSelectionRange(s.value.length, s.value.length); }); }, 250); });
  wireCoverage(body, p, ix, reload);
  body.querySelector('#co-new').addEventListener('click', () => editCourse(null, p, ix, reload));
  body.querySelector('#prov-new').addEventListener('click', () => editProvider(null, reload));
  body.querySelectorAll('[data-course]').forEach(b => b.addEventListener('click', () => editCourse(p.courses.find(c => c.id === b.dataset.course), p, ix, reload)));
  body.querySelectorAll('[data-prov]').forEach(b => b.addEventListener('click', () => editProvider(p.providers.find(x => x.id === b.dataset.prov), reload)));
}

function editCourse(c, p, ix, after, prefill = null) {
  const sup = me.role === 'super_admin';
  const roleIn = t => prefill ? prefill.roles?.[t] || '' : p.links.find(l => l.credential_type_id === t && l.course_id === c?.id)?.role || '';
  const pre = prefill || {};
  const provMatch = pre.provider ? p.providers.find(x => x.name.toLowerCase() === pre.provider.toLowerCase())?.id : null;
  const covered = new Set(c ? p.coverage.filter(x => x.course_id === c.id).map(x => x.designation_id) : []);
  const implied = new Set(c ? (p.implies || []).filter(x => x.course_id === c.id).map(x => x.implied_course_id) : []);
  const impliable = p.courses.filter(x => x.id !== c?.id && (x.is_active || implied.has(x.id)));
  const m = openModal(c ? `Edit ${c.name}` : 'Add course', prefill ? `From ${pre.member}’s suggestion${pre.provider && !provMatch ? `. They named the provider “${pre.provider}”: if it isn’t in the list, cancel, add it under Providers, then come back.` : '.'}` : '', `
    <form id="co-form" class="form" novalidate>
      <label for="co-name">Course name</label><input id="co-name" name="name" maxlength="200" required value="${esc(c?.name || pre.name || '')}">
      <label for="co-prov">Provider</label><select id="co-prov" name="provider">${p.providers.map(x => `<option value="${esc(x.id)}" ${x.id === (c?.provider_id || provMatch) ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
      <div class="row2">
        <div><label for="co-url">Link (optional)</label><input id="co-url" name="url" type="url" placeholder="https://" value="${esc(c?.url || pre.url || '')}"></div>
        <div><label for="co-hours">Planning hours (optional)</label><input id="co-hours" name="hours" type="number" min="0" max="1000" step="0.25" value="${esc(c?.hours ?? '')}"></div>
      </div>
      <label for="co-notes">Staff notes (not shown to members)</label><textarea id="co-notes" name="notes" maxlength="1000">${esc(c?.notes || pre.notes || '')}</textarea>
      ${c ? `<label class="check"><input type="checkbox" name="active" ${c.is_active ? 'checked' : ''}> Active (members can upload certificates for it)</label>` : ''}
      <fieldset><legend>Where it counts</legend><div class="role-grid">
        ${p.types.map(t => `<label for="co-role-${esc(t.key)}">${esc(t.name)}</label><select id="co-role-${esc(t.key)}" data-type="${esc(t.id)}">
          <option value="" ${roleIn(t.id) === '' ? 'selected' : ''}>Not used</option><option value="core" ${roleIn(t.id) === 'core' ? 'selected' : ''}>Core</option><option value="elective" ${roleIn(t.id) === 'elective' ? 'selected' : ''}>Elective</option></select>`).join('')}
      </div></fieldset>
      <fieldset><legend>Covered by these AVIXA credentials</legend><div class="checks">
        ${p.designations.map(d => `<label class="check"><input type="checkbox" name="cover" value="${esc(d.id)}" ${covered.has(d.id) ? 'checked' : ''}> ${esc(d.code)}</label>`).join('')}
      </div><p class="fine">Members holding a ticked credential don’t need a certificate for this course.</p></fieldset>
      <fieldset><legend>Also counts as</legend>
        <p class="fine">A certificate for this course also counts for the courses ticked here, usually lower levels it requires (Level Two also counts Level One). Chains carry on: if Level Two counts Level One, ticking Level Two on Level Three counts both.</p>
        <input type="search" id="co-imp-filter" placeholder="Filter courses" aria-label="Filter courses">
        <div class="checks one-col" id="co-imp">
        ${impliable.map(x => `<label class="check" data-name="${esc(`${x.name} ${ix.provider[x.provider_id]?.name || ''}`.toLowerCase())}"><input type="checkbox" name="implies" value="${esc(x.id)}" ${implied.has(x.id) ? 'checked' : ''}> ${esc(x.name)} <span class="fine">(${esc(ix.provider[x.provider_id]?.name || '')})</span></label>`).join('')}
      </div></fieldset>
      <p class="form-error" id="co-error" hidden></p>
      <div class="actions">
        ${c && sup ? '<button type="button" class="btn danger" id="co-delete">Delete course</button>' : ''}
        <button type="button" class="btn ghost" data-cancel>Cancel</button><button type="submit" class="btn primary">${c ? 'Save' : 'Add course'}</button></div>
    </form>`, { wide: true });
  const form = m.querySelector('#co-form');
  const showErr = msg => { const el = form.querySelector('#co-error'); el.textContent = msg; el.hidden = !msg; };
  if (!p.providers.length) showErr('Add a provider first.');
  form.querySelector('#co-imp-filter').addEventListener('input', e => {
    const q = e.target.value.trim().toLowerCase();
    form.querySelectorAll('#co-imp label').forEach(l => { l.hidden = q && !l.dataset.name.includes(q) && !l.querySelector('input').checked; });
  });
  form.querySelector('#co-imp-filter').addEventListener('keydown', e => { if (e.key === 'Enter') e.preventDefault(); });
  form.addEventListener('submit', e => {
    e.preventDefault();
    busy(form.querySelector('button[type=submit]'), async () => {
      const values = {
        name: form.name.value.trim(), provider_id: form.provider.value, url: form.url.value.trim() || null,
        hours: form.hours.value === '' ? null : Number(form.hours.value), notes: form.notes.value.trim() || null,
        roles: Object.fromEntries([...form.querySelectorAll('select[data-type]')].map(s => [s.dataset.type, s.value || null])),
        covered_by: [...form.querySelectorAll('input[name=cover]:checked')].map(i => i.value),
        implies: [...form.querySelectorAll('input[name=implies]:checked')].map(i => i.value),
      };
      if (prefill?.suggestion_id) values.suggestion_id = prefill.suggestion_id;
      if (c) values.is_active = form.active.checked;
      try {
        const r = c ? await admin.updateCourse(c.id, values) : await admin.createCourse(values);
        if (!r.ok) return showErr(r.message);
        closeModal(); toast((c ? 'Saved.' : 'Course added.') + recheckNote(r.recheck)); after();
      } catch (err) { showErr(err.message); }
    });
  });
  form.querySelector('#co-delete')?.addEventListener('click', ev => {
    const btn = ev.currentTarget;
    if (btn.dataset.confirm !== '1') {
      btn.dataset.confirm = '1'; btn.textContent = 'Click again to delete';
      return showErr(`Delete “${c.name}”? It’s removed from every credential. If members have uploaded certificates for it, it will be hidden instead, so their records and files are kept.`);
    }
    busy(btn, async () => {
      let r;
      try { r = await admin.deleteCourse(c.id); } catch (err) { return showErr(err.message); }
      if (!r.ok) return showErr(r.message);
      closeModal();
      toast((r.result === 'deleted' ? `${c.name} was deleted.` : `${c.name} has uploads, so it was hidden instead of deleted. It no longer counts toward any credential.`) + recheckNote(r.recheck));
      after();
    }, 'Deleting…');
  });
}

function editProvider(p, after) {
  const sup = me.role === 'super_admin';
  const m = openModal(p ? `Edit ${p.name}` : 'Add provider', p ? '' : 'Then add its courses on this tab.', `
    <form id="pv-form" class="form" novalidate><label for="pv-name">Provider name</label><input id="pv-name" name="name" maxlength="120" required value="${esc(p?.name || '')}">
    <label for="pv-url">Website (optional)</label><input id="pv-url" name="url" type="url" placeholder="https://" value="${esc(p?.website_url || '')}">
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
        const r = p ? await admin.updateProvider(p.id, values) : await admin.createProvider(values);
        if (!r.ok) return showErr(r.message);
        closeModal(); toast(p ? 'Saved.' : 'Provider added.'); after();
      } catch (err) { showErr(err.message); }
    });
  });
  form.querySelector('#pv-delete')?.addEventListener('click', ev => {
    const btn = ev.currentTarget;
    if (btn.dataset.confirm !== '1') { btn.dataset.confirm = '1'; btn.textContent = 'Click again to delete'; return showErr(`Delete “${p.name}”? Only possible when it has no courses.`); }
    busy(btn, async () => {
      let r;
      try { r = await admin.deleteProvider(p.id); } catch (err) { return showErr(err.message); }
      if (!r.ok) return showErr(r.message);
      closeModal(); toast(`${p.name} was deleted.`); after();
    }, 'Deleting…');
  });
}

// ---------------------------------------------------------------- suggestions
const SUGGEST_STATUS = { new: ['uploaded', 'New'], added: ['verified', 'Added'], declined: ['none', 'Not added'] };
async function suggestions(body) {
  const [r, p] = await Promise.all([admin.suggestions(state.suggestFilter), admin.program()]);
  const ix = indexProgram(p);
  const typeName = id => p.types.find(t => t.id === id)?.name;
  body.innerHTML = `
    <div class="toolbar"><div class="seg" role="group" aria-label="Filter suggestions">
      ${[['new', 'New'], ['added', 'Added'], ['declined', 'Not added'], ['all', 'All']].map(([k, l]) => `<button type="button" data-sf="${k}" aria-pressed="${state.suggestFilter === k}">${l}${k !== 'all' && r.counts[k] ? ` (${r.counts[k]})` : ''}</button>`).join('')}
    </div></div>
    <p class="fine">Courses members think should count. <b>Add course</b> opens the course form filled in from the suggestion; <b>Not adding</b> lets you leave a note the member sees.</p>
    <div class="table-wrap"><table class="data">
      <thead><tr><th>Course</th><th>Suggested for</th><th>Member</th><th>Status</th><th></th></tr></thead>
      <tbody>${r.rows.map(x => { const link = safeUrl(x.url); const [cls, label] = SUGGEST_STATUS[x.status]; return `<tr>
        <td><b>${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${esc(x.name)}</a>` : esc(x.name)}</b>
          <div class="fine">${esc([x.provider, x.cost ? `Cost: ${x.cost}` : ''].filter(Boolean).join(' · ') || x.url)}</div>
          ${x.notes ? `<div class="fine">“${esc(x.notes)}”</div>` : ''}</td>
        <td class="fine">${esc(typeName(x.credential_type_id) || 'Not sure')} · ${esc(x.role || 'not sure')}</td>
        <td>${esc(x.full_name || 'Member')}<div class="fine">${fmtDate(x.created_at)}</div></td>
        <td>${pill(cls, label)}${x.status === 'added' && x.course_name ? `<div class="fine">as ${esc(x.course_name)}</div>` : ''}
          ${x.status === 'declined' && x.review_note ? `<div class="fine">“${esc(x.review_note)}”</div>` : ''}
          ${x.reviewer_name && x.status !== 'new' ? `<div class="fine">by ${esc(x.reviewer_name)}</div>` : ''}</td>
        <td class="nowrap">${x.status === 'new' ? `<button class="btn small primary" type="button" data-sg-add="${esc(x.id)}">Add course</button> <button class="btn small" type="button" data-sg-decline="${esc(x.id)}">Not adding</button>`
          : x.status === 'declined' ? `<button class="btn small ghost" type="button" data-sg-reopen="${esc(x.id)}">Reopen</button>` : ''}
          <button class="btn small ghost" type="button" data-sg-delete="${esc(x.id)}" aria-label="Delete suggestion ${esc(x.name)}">Delete</button></td></tr>`; }).join('') || '<tr><td colspan="5" class="fine">No suggestions here.</td></tr>'}</tbody></table></div>`;
  const reload = () => suggestions(body);
  const row = id => r.rows.find(x => x.id === id);
  body.querySelectorAll('[data-sf]').forEach(b => b.addEventListener('click', () => { state.suggestFilter = b.dataset.sf; reload(); }));
  body.querySelectorAll('[data-sg-add]').forEach(b => b.addEventListener('click', () => {
    const x = row(b.dataset.sgAdd);
    editCourse(null, p, ix, reload, {
      suggestion_id: x.id, member: x.full_name || 'a member', name: x.name, provider: x.provider,
      url: /^https:\/\//i.test(x.url) ? x.url : '',
      notes: [`Suggested by ${x.full_name || 'a member'}.`, x.cost ? `Cost: ${x.cost}.` : '', x.notes ? `“${x.notes}”` : ''].filter(Boolean).join(' ').slice(0, 1000),
      roles: x.credential_type_id && x.role ? { [x.credential_type_id]: x.role } : {},
    });
  }));
  body.querySelectorAll('[data-sg-delete]').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.textContent = 'Click again to delete'; b.removeAttribute('aria-label'); b.classList.add('danger'); return; }
    busy(b, async () => {
      const res = await admin.deleteSuggestion(b.dataset.sgDelete);
      if (!res.ok) return toast(res.message, 'error');
      toast('Suggestion deleted.'); reload();
    }, 'Deleting…');
  }));
  body.querySelectorAll('[data-sg-reopen]').forEach(b => b.addEventListener('click', () => busy(b, async () => {
    const res = await admin.reviewSuggestion(b.dataset.sgReopen, 'new');
    if (!res.ok) return toast(res.message, 'error');
    toast('Reopened.'); reload();
  })));
  body.querySelectorAll('[data-sg-decline]').forEach(b => b.addEventListener('click', () => {
    const x = row(b.dataset.sgDecline);
    const m = openModal(`Not adding ${x.name}`, `${x.full_name || 'The member'} will see “Not added” and your note on their page.`, `
      <form id="sd-form" class="form" novalidate>
        <label for="sd-note">Note to the member (optional)</label><textarea id="sd-note" name="note" maxlength="500" placeholder="e.g. Thanks! It overlaps with Dante Level 2, which already counts."></textarea>
        <p class="form-error" id="sd-error" hidden></p>
        <div class="actions"><button type="button" class="btn ghost" data-cancel>Cancel</button><button type="submit" class="btn primary">Mark not added</button></div>
      </form>`);
    const form = m.querySelector('#sd-form');
    form.addEventListener('submit', e => {
      e.preventDefault();
      busy(form.querySelector('button[type=submit]'), async () => {
        const el = form.querySelector('#sd-error');
        try {
          const res = await admin.reviewSuggestion(x.id, 'declined', form.note.value.trim());
          if (!res.ok) { el.textContent = res.message; el.hidden = false; return; }
          closeModal(); toast('Marked not added.'); reload();
        } catch (err) { el.textContent = err.message; el.hidden = false; }
      });
    });
  }));
}

// ---------------------------------------------------------------- team
async function team(body) {
  const staff = (await admin.members({ search: '', limit: 200 })).rows.filter(x => x.staff_role);
  const isSuper = me.role === 'super_admin';
  body.innerHTML = `
    <p class="fine">Admins review uploads and manage credentials and courses. Super admins can also manage this team. People must sign in to this site once before you can add them.</p>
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
  update_credential_types: 'Edited a credential', set_course_role: 'Moved a course', set_alternatives: 'Changed courses accepted instead',
  insert_courses: 'Added a course', update_courses: 'Edited a course', delete_courses: 'Deleted a course',
  add_coverage: 'AVIXA coverage added', remove_coverage: 'AVIXA coverage removed',
  add_implies: '“Also counts as” added', remove_implies: '“Also counts as” removed',
  set_avixa_grants: 'Changed what an AVIXA credential meets', update_designations: 'Changed an AVIXA badge',
  review_suggestion: 'Reviewed a course suggestion', delete_suggestion: 'Deleted a course suggestion',
  insert_providers: 'Added a provider', update_providers: 'Edited a provider', delete_providers: 'Deleted a provider',
};
async function audit(body) {
  const [rows, p] = await Promise.all([admin.audit(), admin.program().catch(() => null)]);
  const ix = p ? indexProgram(p) : null;
  const typeById = id => p?.types.find(t => t.id === id)?.name || 'a credential';
  const courseName = id => ix?.course[id]?.name || 'a course';
  const desigCode = id => ix?.desig[id]?.code || 'AVIXA';
  const who = (id, name) => !id ? 'System' : esc(name || 'Unknown');
  const FIELD = { name: 'name', description: 'description', electives_required: 'elective courses needed', electives_hours: 'elective hours needed', prerequisite_id: 'prerequisite', badge_id: 'Mighty badge',
    provider_id: 'provider', url: 'link', hours: 'hours', notes: 'notes', is_active: 'active', website_url: 'website' };
  const changed = d => Object.keys(d || {}).filter(k => k !== 'name').map(k => FIELD[k] || k).join(', ');
  const detail = r => {
    const d = r.details || {};
    switch (r.action) {
      case 'credential_earned': case 'credential_ended': case 'badge_added': case 'badge_removed':
        return esc(String(d.credential || '').startsWith('avixa:') ? `AVIXA ${d.credential.slice(6)}` : typeName(d.credential || ''));
      case 'set_avixa_grants': return esc(`${d.code}: ${[...(d.added || []).map(t => `+${typeById(t)}`), ...(d.removed || []).map(t => `−${typeById(t)}`)].join(', ')}`);
      case 'update_designations': return esc(`${d.code}: badge ${d.badge_id?.from || 'none'} → ${d.badge_id?.to || 'none'}`);
      case 'badge_sync_failed': return esc(`${d.credential ? `${typeName(d.credential)}: ` : ''}${d.message || ''}`);
      case 'set_course_role': return esc(`${courseName(d.course_id)} in ${typeById(d.credential_type_id)}: ${d.from || 'not used'} → ${d.to || 'removed'}`);
      case 'set_alternatives': return esc(`${courseName(d.course_id)} in ${typeById(d.credential_type_id)}: ${[...(d.added || []).map(c => `+${courseName(c)}`), ...(d.removed || []).map(c => `−${courseName(c)}`)].join(', ')}`);
      case 'add_coverage': case 'remove_coverage': return esc(`${desigCode(d.designation_id)} · ${courseName(d.course_id)}`);
      case 'add_implies': case 'remove_implies': return esc(`${courseName(d.course_id)} → ${courseName(d.implied_course_id)}`);
      case 'update_credential_types': case 'update_courses': case 'update_providers': return esc(`${d.name ? `${d.name}: ` : ''}${changed(d)}`);
      case 'delete_suggestion': return esc(d.name || '');
      case 'review_suggestion': return esc(`${d.name}: ${({ added: 'added', declined: 'not added', new: 'reopened' })[d.status] || d.status}${d.note ? ` (“${d.note}”)` : ''}`);
      case 'set_role': return `${esc(d.from || 'none')} → ${esc(d.to || 'none')}`;
      default: return typeof d.name === 'string' ? esc(d.name) : d.reason ? `“${esc(d.reason)}”` : '';
    }
  };
  body.innerHTML = `<p class="fine">The latest 150 entries. Every staff action and every change to credentials, courses or providers is recorded.</p>
    <div class="table-wrap"><table class="data"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Member</th><th>Details</th></tr></thead><tbody>
    ${rows.map(r => `<tr><td class="num">${new Date(r.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td>
      <td>${who(r.actor, r.actor_name)}</td><td>${esc(ACTION[r.action] || r.action.replace(/_/g, ' '))}</td><td>${r.target_user ? who(r.target_user, r.target_name) : ''}</td><td class="fine">${detail(r)}</td></tr>`).join('')}
    </tbody></table></div>`;
}
