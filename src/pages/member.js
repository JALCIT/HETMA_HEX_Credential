// Member dashboard: progress on each HEx credential (core courses and electives), AVIXA
// credentials that cover courses, uploads, and links to earned credentials.
import { loadMe, submitCertificate, fileUrl, suggestCourse, withdrawSuggestion } from '../api.js';
import { shell } from '../shell.js';
import { esc, icon, toast, openModal, closeModal, busy, safeUrl } from '../lib/dom.js';
import { openFile } from '../lib/open.js';
import { itemStatus, progressOf, fmtDate, checkFile, today, credentialId, badgeSrc, avixaBadgeSrc } from '../lib/credential.js';

const LABEL = { none: 'Not started', uploaded: 'Uploaded', verified: 'Verified by HETMA', expired: 'Expired', revoked: 'Revoked by HETMA' };
const TIER = { higher_ed: 'Higher Ed Hub', general: 'General member', none: '' };
const hours = h => (h ? `${Number(h)} hr${Number(h) === 1 ? '' : 's'}` : '');

function ring(done, total, size = 92) {
  const r = 38, c = 2 * Math.PI * r, f = total ? (c * done) / total : 0;
  return `<svg class="ring" style="width:${size}px;height:${size}px" viewBox="0 0 92 92" role="img" aria-label="${done} of ${total} done">
    <circle cx="46" cy="46" r="${r}" fill="none" class="ring-track" stroke-width="9"/>
    <circle cx="46" cy="46" r="${r}" fill="none" class="ring-fill" stroke-width="9" stroke-linecap="round" stroke-dasharray="${f} ${c}" transform="rotate(-90 46 46)"/>
    <text x="46" y="52" text-anchor="middle">${done}/${total}</text></svg>`;
}

export async function renderMember(session, params) {
  const user = session.user;
  const main = shell('<p class="loading">Loading your progress…</p>', { user, role: session.role });
  let me;
  try {
    me = await loadMe(); // the server re-checks credentials first (an upload may have expired)
  } catch (e) { main.innerHTML = `<div class="notice error">${esc(e.message)}</div>`; return; }
  const page = shell('', { user, role: me.role }); // re-render with the role known (Admin link)
  draw(page, me, params, null);
}

function draw(page, me, params, openKey) {
  const { profile, credentials, submissions } = me;
  const course = Object.fromEntries(me.courses.map(c => [c.id, c]));
  const desig = Object.fromEntries(me.designations.map(d => [d.id, d]));
  const typeName = Object.fromEntries(credentials.map(c => [c.id, c.name]));
  const tier = TIER[profile?.membership_tier] || '';
  const blocked = Boolean(profile?.upload_blocked);
  const earned = credentials.filter(c => c.status === 'active');
  const firstOpen = openKey || credentials.find(c => c.status !== 'active')?.key;

  page.innerHTML = `
    ${params.get('welcome') ? `<div class="notice ok">${icon('check')}<span>Welcome to HETMA! Your community account is ready, and you can start uploading certificates.</span></div>` : ''}
    ${blocked ? `<div class="notice error">${icon('lock')}<span>Uploads are paused on your account. Contact HETMA for details.</span></div>` : ''}
    ${earned.map(c => earnedCard(c)).join('')}
    ${credentials.filter(c => c.status === 'inactive').map(c => `<div class="notice warn">${icon('info')}<span>Your ${esc(c.name)} credential is no longer active because an upload was revoked or expired, or the requirements changed. Complete what’s missing below to restore it.</span></div>`).join('')}

    <section class="card overview" aria-label="Your progress">
      <div class="overview-head">
        <p class="eyebrow">${esc(profile?.full_name || 'Your progress')}${tier ? ` · ${esc(tier)}` : ''}</p>
        <h1>Your HEx credentials</h1>
        <p class="fine">Each credential needs all of its core courses plus elective hours, or a current AVIXA credential that meets it. One certificate counts toward every credential that uses that course. Uploads count as soon as you submit them; HETMA spot-checks certificates and may revoke any that aren’t genuine.</p>
      </div>
      <div class="minis">${credentials.map(c => { const p = progressOf(c.progress); return `
        <a class="mini" href="#cred-${esc(c.key)}" data-jump="${esc(c.key)}">${badgeSrc(c.key) && c.status === 'active' ? `<img class="badge-img" src="${esc(badgeSrc(c.key))}" alt="${esc(c.name)} badge" width="76" height="76">` : ring(p.done, p.total, 76)}
          <span><b>${esc(c.name)}</b><span class="fine">${c.status === 'active' ? 'Earned' : !c.progress.prerequisiteMet && c.prerequisite_id ? (c.progress.granted_by ? `Met by AVIXA ${esc(desig[c.progress.granted_by]?.code || '')}; needs ${esc(typeName[c.prerequisite_id] || 'its prerequisite')}` : `After ${esc(typeName[c.prerequisite_id] || 'its prerequisite')}`) : `${p.total - p.done} to go`}</span></span></a>`; }).join('')}
      </div>
    </section>

    <section class="card" aria-labelledby="avixa-title">
      <h2 id="avixa-title" class="block-title">AVIXA credentials</h2>
      <p class="fine">If you hold a current CTS, CTS-D, CTS-I or ANP, upload your AVIXA certificate with its expiry date. Each one meets the HEx credential shown (or covers the courses listed), and adds its badge to your community profile while it’s current.</p>
      <ul class="rows">${me.designations.map(d => designationRow(d, submissions, course, blocked, typeName, desig)).join('')}</ul>
    </section>

    ${credentials.map(c => credentialBlock(c, { course, desig, typeName, submissions, blocked, open: c.key === firstOpen })).join('')}

    <section class="card suggest" aria-labelledby="suggest-title">
      <div class="suggest-head">
        <div><h2 id="suggest-title" class="block-title">Notice a valuable course missing?</h2>
          <p class="fine">Tell us about it. HETMA reviews every suggestion and may add it to a credential.</p></div>
        <button class="btn" type="button" id="suggest">${icon('plus')}Suggest a course</button>
      </div>
      ${(me.suggestions || []).length ? `<ul class="rows">${me.suggestions.map(x => `<li class="row-item"><div class="row-main">
        <span class="row-name">${courseLine({ name: x.name, url: x.url })}</span>
        <span class="meta">Suggested ${fmtDate(x.created_at)}</span>
        ${x.status === 'declined' && x.review_note ? `<div class="reason"><b>HETMA’s note:</b> ${esc(x.review_note)}</div>` : ''}</div>
        <div class="row-actions">${SUGGEST_CHIP[x.status] || ''}${x.status === 'new' ? `<button class="btn small ghost" type="button" data-withdraw="${esc(x.id)}" aria-label="Withdraw ${esc(x.name)}">Withdraw</button>` : ''}</div></li>`).join('')}</ul>` : ''}
    </section>`;
  page.querySelector('#suggest').addEventListener('click', () => openSuggest(credentials, () => refresh(page, null)));
  page.querySelectorAll('[data-withdraw]').forEach(b => b.addEventListener('click', () => busy(b, async () => {
    try {
      const r = await withdrawSuggestion(b.dataset.withdraw);
      if (!r.ok) return toast(r.message, 'error');
      toast('Suggestion withdrawn.'); refresh(page, null);
    } catch (err) { toast(err.message, 'error'); }
  }, 'Withdrawing…')));

  page.querySelectorAll('[data-copy]').forEach(b => b.addEventListener('click', async () => {
    const url = b.dataset.copy;
    try { await navigator.clipboard.writeText(url); toast('Link copied.'); } catch { toast('Copy the link from the page.', 'error'); }
  }));
  page.querySelectorAll('[data-jump]').forEach(a => a.addEventListener('click', e => {
    e.preventDefault();
    const d = page.querySelector(`#cred-${a.dataset.jump}`);
    if (d) { d.open = true; d.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  }));
  const after = key => () => refresh(page, key);
  page.querySelectorAll('[data-upload]').forEach(b => b.addEventListener('click', () => {
    const options = b.dataset.upload.split(',');
    openUpload({ kind: 'course', options, course }, b.closest('details')?.dataset.key, after(b.closest('details')?.dataset.key));
  }));
  page.querySelectorAll('[data-upload-designation]').forEach(b => b.addEventListener('click', () => openUpload({ kind: 'designation', designation: desig[b.dataset.uploadDesignation], course }, null, after(null))));
  page.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => openFile(fileUrl(b.dataset.view))));
}

function earnedCard(c) {
  const url = `${location.origin}/#/c/${c.slug}`;
  return `<section class="earned" aria-label="${esc(c.name)} earned">
    <div class="earned-head"><img class="${badgeSrc(c.key) ? 'badge-img' : ''}" src="${esc(badgeSrc(c.key) || '/assets/hetma-logo.svg')}" alt="${esc(c.name)} badge" width="72" height="72"><div>
      <p class="eyebrow">Earned ${fmtDate(c.earned_at)}</p>
      <h2>You’ve earned ${esc(c.name)}</h2></div></div>
    <p>It’s on your community profile as a badge. Share your credential page, or add it to LinkedIn: <b>Add profile section → Licenses &amp; certifications</b>, with <b>HETMA</b> as the issuing organization, <b>${esc(credentialId(c.slug, c.earned_at))}</b> as the credential ID and the link below as the credential URL.</p>
    <div class="copyrow"><code>${esc(url)}</code>
      <button class="btn" type="button" data-copy="${esc(url)}">${icon('share')}Copy link</button>
      <a class="btn ghost" href="#/c/${esc(c.slug)}">View page</a></div>
  </section>`;
}

function designationRow(d, submissions, course, blocked, typeName, desig) {
  const { status, submission: s } = itemStatus(d.id, submissions, 'designation_id');
  const covers = d.covers.map(id => course[id]?.name).filter(Boolean);
  const meets = (d.grants || []).map(id => typeName[id]).filter(Boolean);
  const what = [meets.length ? `Meets all of ${meets.join(' and ')}` : '', covers.length ? `${meets.length ? 'also covers' : 'Covers'}: ${covers.join(', ')}` : ''].filter(Boolean).join('; ') || 'Doesn’t count toward a HEx credential yet';
  // Holding CTS-D or CTS-I also counts as CTS.
  const through = ['none', 'expired', 'revoked'].includes(status)
    ? (d.implied_by || []).map(id => ({ id, ...itemStatus(id, submissions, 'designation_id') })).find(x => x.status === 'uploaded' || x.status === 'verified') : null;
  const throughCode = through ? desig[through.id]?.code || 'AVIXA' : null;
  const held = status === 'uploaded' || status === 'verified' || Boolean(through);
  const canUpload = !blocked; // always: a renewal can be uploaded before the current proof expires
  return `<li class="row-item">
    <div class="row-main">
      <span class="row-name avixa-name">${avixaBadgeSrc(d.code) ? `<img class="badge-sm ${held ? '' : 'dim'}" src="${esc(avixaBadgeSrc(d.code))}" alt="" width="40" height="40">` : ''}<span>${esc(d.code)} <span class="fine">· ${esc(d.name)}</span></span></span>
      <span class="meta">${esc(what)}${through ? ` · counts through your ${esc(throughCode)} until ${fmtDate(through.submission.expires_on)}` : s && status !== 'revoked' ? ` · ${status === 'expired' ? 'expired' : 'expires'} ${fmtDate(s.expires_on)}` : ''}</span>
      ${status === 'revoked' && s.revoke_reason ? `<div class="reason"><b>HETMA’s note:</b> ${esc(s.revoke_reason)}</div>` : ''}
    </div>
    <div class="row-actions">
      ${through ? `<span class="chip s-verified">Through ${esc(throughCode)}</span>` : status === 'none' ? '' : `<span class="chip s-${status}">${LABEL[status]}</span>`}
      ${s && status !== 'revoked' ? `<button class="btn small ghost" type="button" data-view="${esc(s.id)}">${icon('eye')}View</button>` : ''}
      ${canUpload ? `<button class="btn small ${['revoked', 'expired'].includes(status) && !through ? 'primary' : ''}" type="button" data-upload-designation="${esc(d.id)}">${icon('upload')}${status === 'none' ? 'I hold this' : held && !through ? 'Upload renewal' : 'Upload again'}</button>` : ''}
    </div></li>`;
}

function courseLine(c) {
  if (!c) return '';
  const link = safeUrl(c.url);
  return `${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${esc(c.name)}</a>` : esc(c.name)}`;
}

function credentialBlock(c, ctx) {
  const p = c.progress;
  const prog = progressOf(p);
  const locked = c.prerequisite_id && !p.prerequisiteMet;
  const status = c.status === 'active' ? '<span class="chip s-verified">Earned</span>'
    : c.status === 'inactive' ? '<span class="chip s-expired">No longer active</span>'
    : `<span class="chip s-none">${prog.done} of ${prog.total}</span>`;
  return `<details class="cred-block card" id="cred-${esc(c.key)}" data-key="${esc(c.key)}" ${ctx.open ? 'open' : ''}>
    <summary><span class="cred-title">${badgeSrc(c.key) ? `<img class="badge-sm ${c.status === 'active' ? '' : 'dim'}" src="${esc(badgeSrc(c.key))}" alt="" width="44" height="44">` : ''}<span class="block-title">${esc(c.name)}</span>${status}</span>
      <span class="fine">${esc(c.description || '')}</span></summary>
    ${p.granted_by ? `<div class="notice ok">${icon('check')}<span>Your AVIXA ${esc(ctx.desig[p.granted_by]?.code || 'credential')} meets every requirement of ${esc(c.name)}${locked ? `. It will be awarded once you have ${esc(ctx.typeName[c.prerequisite_id] || 'the prerequisite')}` : ''}. The courses below are optional.</span></div>`
      : locked ? `<div class="notice">${icon('lock')}<span>Earn ${esc(ctx.typeName[c.prerequisite_id] || 'the prerequisite')} first. You can upload these now; they’ll count as soon as you have it.</span></div>` : ''}
    ${grantNote(c, ctx)}
    <h3 class="sub">Core courses <span class="fine">· ${p.coreMet} of ${p.coreTotal} done, all required</span></h3>
    <ul class="rows">${p.core.map(r => coreRow(r, ctx)).join('') || '<li class="row-item fine">No core courses.</li>'}</ul>
    <h3 class="sub">Electives <span class="fine">· ${electiveSummary(p)}</span></h3>
    <ul class="rows">${p.electives.map(e => electiveRow(e, ctx)).join('') || '<li class="row-item fine">No electives.</li>'}</ul>
  </details>`;
}

// One row's status chip, note and buttons, from what satisfies it (or the best upload to show).
function rowState(courseIds, satisfiedBy, via, designationId, ctx, from) {
  if (via === 'designation') return { chip: `<span class="chip s-verified">Covered by ${esc(ctx.desig[designationId]?.code || 'AVIXA')}</span>`, sub: null, upload: false };
  if (via === 'implied') return { chip: `<span class="chip s-verified" title="${esc(ctx.course[from]?.name || '')}">Counted through ${esc(ctx.course[from]?.name || 'a higher level')}</span>`, sub: null, upload: false };
  const show = satisfiedBy ? itemStatus(satisfiedBy, ctx.submissions)
    : courseIds.map(id => itemStatus(id, ctx.submissions)).find(x => x.status !== 'none') || { status: 'none', submission: null };
  const s = show.submission;
  return {
    status: show.status,
    chip: show.status === 'none' ? '' : `<span class="chip s-${show.status}">${LABEL[show.status]}</span>`,
    view: s && show.status !== 'revoked' ? `<button class="btn small ghost" type="button" data-view="${esc(s.id)}">${icon('eye')}View</button>` : '',
    sub: s,
    // A certificate that expires can be renewed: upload the new one any time.
    renew: Boolean(satisfiedBy && s?.expires_on && (show.status === 'uploaded' || show.status === 'verified')),
    upload: !ctx.blocked && (!satisfiedBy || Boolean(s?.expires_on && (show.status === 'uploaded' || show.status === 'verified'))),
  };
}

function coreRow(r, ctx) {
  const main = ctx.course[r.course_id];
  const options = [r.course_id, ...r.alternatives].filter(id => ctx.course[id]);
  const st = rowState(options, r.satisfied_by, r.via, r.designation_id, ctx, r.from);
  const usedAlt = r.satisfied_by && r.satisfied_by !== r.course_id ? ctx.course[r.satisfied_by] : null;
  const s = st.sub;
  const meta = [main?.provider, hours(main?.hours)].filter(Boolean).join(' · ');
  return `<li class="row-item">
    <div class="row-main">
      ${r.label ? `<span class="eyebrow">${esc(r.label)}</span>` : ''}
      <span class="row-name">${courseLine(main)}</span>
      <span class="meta">${esc(meta)}${s && st.status !== 'revoked' ? ` · completed ${fmtDate(s.completion_date)}${s.expires_on ? ` · ${st.status === 'expired' ? 'expired' : 'expires'} ${fmtDate(s.expires_on)}` : ''}` : ''}</span>
      ${options.length > 1 ? `<span class="meta">${usedAlt ? `Met with <b>${esc(usedAlt.name)}</b> (${esc(usedAlt.provider)})` : `Also accepted: ${options.slice(1).map(id => `${courseLine(ctx.course[id])} (${esc(ctx.course[id].provider)})`).join(', ')}`}</span>` : ''}
      ${st.status === 'revoked' && s?.revoke_reason ? `<div class="reason"><b>HETMA’s note:</b> ${esc(s.revoke_reason)}</div>` : ''}
    </div>
    <div class="row-actions">${st.chip}${st.view || ''}
      ${st.upload ? `<button class="btn small ${st.renew ? '' : 'primary'}" type="button" data-upload="${esc((st.renew ? [r.satisfied_by] : options).join(','))}">${icon('upload')}${st.renew ? 'Upload renewal' : st.status === 'none' ? 'Upload' : 'Upload again'}</button>` : ''}
    </div></li>`;
}

// "8 of 12 hours" and/or "2 of 3 courses", whichever the credential needs.
function electiveSummary(p) {
  const parts = [];
  if (p.electivesHoursRequired) parts.push(`${Math.min(p.electivesHours, p.electivesHoursRequired)} of ${p.electivesHoursRequired} hours${p.electivesHours > p.electivesHoursRequired ? ` (${p.electivesHours} done)` : ''}`);
  if (p.electivesRequired) parts.push(`${Math.min(p.electivesCounted, p.electivesRequired)} of ${p.electivesRequired} courses`);
  return parts.length ? `${parts.join(' and ')} needed` : 'optional';
}
// Which AVIXA credentials meet this whole credential (when the member doesn't have one yet).
function grantNote(c, ctx) {
  if (c.progress.granted_by || c.status === 'active') return '';
  const codes = Object.values(ctx.desig).filter(d => (d.grants || []).includes(c.id)).map(d => d.code);
  return codes.length ? `<p class="fine">Hold a current AVIXA ${esc(codes.join(', ').replace(/, ([^,]*)$/, ' or $1'))}? Add it under AVIXA credentials above and it meets all of ${esc(c.name)}.</p>` : '';
}

function electiveRow(e, ctx) {
  const c = ctx.course[e.course_id];
  const st = rowState([e.course_id], e.done && e.via === 'upload' ? e.course_id : null, e.via, e.designation_id, ctx, e.from);
  const s = st.sub;
  const meta = [c?.provider, hours(c?.hours)].filter(Boolean).join(' · ');
  return `<li class="row-item">
    <div class="row-main">
      <span class="row-name">${courseLine(c)}</span>
      <span class="meta">${esc(meta)}${c && !c.hours ? ' · <b>Hours not set yet</b> (doesn’t add elective hours until HETMA sets them)' : ''}${s && st.status !== 'revoked' ? ` · completed ${fmtDate(s.completion_date)}` : ''}${e.done && !e.counted ? ' · <b>already used for a core course here</b>' : ''}</span>
      ${st.status === 'revoked' && s?.revoke_reason ? `<div class="reason"><b>HETMA’s note:</b> ${esc(s.revoke_reason)}</div>` : ''}
    </div>
    <div class="row-actions">${st.chip}${st.view || ''}
      ${st.upload ? `<button class="btn small" type="button" data-upload="${esc(e.course_id)}">${icon('upload')}${st.renew ? 'Upload renewal' : st.status === 'none' ? 'Upload' : 'Upload again'}</button>` : ''}
    </div></li>`;
}

async function refresh(page, openKey) {
  const me = await loadMe();
  draw(page, me, new URLSearchParams(), openKey);
  if (openKey) page.querySelector(`#cred-${openKey}`)?.scrollIntoView({ block: 'start' });
}

function openUpload(target, credKey, done) {
  const isDesig = target.kind === 'designation';
  const options = isDesig ? [] : target.options.map(id => target.course[id]).filter(Boolean);
  const title = isDesig ? `AVIXA ${target.designation.code}` : options.length > 1 ? 'Upload a certificate' : options[0].name;
  const subtitle = isDesig ? `${target.designation.name}. Upload your AVIXA certificate; it covers the courses mapped to it until it expires.`
    : options.length > 1 ? 'Any one of these courses counts. Pick the one your certificate is for.' : `${options[0].provider}. Upload the certificate of completion the provider gave you.`;
  const modal = openModal(title, subtitle, `
    <form id="upload-form" class="form" novalidate>
      ${options.length > 1 ? `<label for="up-course">Course</label><select id="up-course" name="course">${options.map(c => `<option value="${esc(c.id)}">${esc(c.name)} (${esc(c.provider)})</option>`).join('')}</select>` : ''}
      <div class="row2">
        <div><label for="up-date">${isDesig ? 'Date earned' : 'Completion date'}</label><input id="up-date" name="completion" type="date" max="${today()}" value="${today()}" required></div>
        <div><label for="up-exp">${isDesig ? 'Expires' : 'Expires (optional)'}</label><input id="up-exp" name="expires" type="date" ${isDesig ? `min="${today()}" required` : ''}></div>
      </div>
      <label for="up-file">Certificate file</label>
      <input id="up-file" name="file" type="file" accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg" required>
      <p class="fine">PDF, PNG or JPG, up to 10 MB. Only you and HETMA staff can open it.</p>
      <label class="attest"><input type="checkbox" id="up-attest" name="attest"><span>I confirm this certificate is genuine and was issued to me. I understand HETMA may verify it and revoke my credential if it is not.</span></label>
      <p class="form-error" id="up-error" role="alert" hidden></p>
      <div class="actions"><button type="button" class="btn ghost" data-cancel>Cancel</button><button type="submit" class="btn primary" id="up-submit" disabled>Submit</button></div>
    </form>`);
  const form = modal.querySelector('#upload-form');
  const err = form.querySelector('#up-error');
  const showErr = m => { err.textContent = m; err.hidden = !m; };
  form.attest.addEventListener('change', () => { form.querySelector('#up-submit').disabled = !form.attest.checked; });
  form.addEventListener('submit', e => {
    e.preventDefault();
    busy(form.querySelector('#up-submit'), async () => {
      showErr('');
      const file = form.file.files[0];
      const problem = await checkFile(file);
      if (problem) return showErr(problem);
      if (!form.completion.value) return showErr(isDesig ? 'Add the date you earned it.' : 'Add the date you completed the training.');
      if (isDesig && !form.expires.value) return showErr('Add the date your AVIXA credential expires.');
      if (!form.attest.checked) return showErr('Tick the statement to confirm the certificate is genuine.');
      const courseId = isDesig ? null : (form.course?.value || options[0].id);
      try {
        const r = await submitCertificate(file, {
          course_id: courseId, designation_id: isDesig ? target.designation.id : null,
          completion_date: form.completion.value, expires_on: form.expires.value || null,
        });
        if (!r.ok) return showErr(r.message);
        closeModal();
        toast(r.earned?.length ? `Congratulations, you’ve earned a new HEx credential!` : isDesig ? `AVIXA ${target.designation.code} added. It covers its courses now.` : 'Uploaded. It counts toward your credentials now.');
        done();
      } catch (e2) { showErr(e2.message); }
    }, 'Uploading…');
  });
}

const SUGGEST_CHIP = {
  new: '<span class="chip s-uploaded">Under review</span>',
  added: '<span class="chip s-verified">Added</span>',
  declined: '<span class="chip s-none">Not added</span>',
};

// "Notice a valuable course missing?" — goes to HETMA's admins for review.
function openSuggest(credentials, done) {
  const m = openModal('Suggest a course', 'Tell us about a course you think should count toward a HEx credential.', `
    <form id="sg-form" class="form" novalidate>
      <label for="sg-name">Course name</label><input id="sg-name" name="name" maxlength="200" required>
      <label for="sg-url">Course website</label><input id="sg-url" name="url" type="url" maxlength="500" placeholder="https://" required>
      <div class="row2">
        <div><label for="sg-prov">Provider (optional)</label><input id="sg-prov" name="provider" maxlength="120" placeholder="e.g. Shure, Biamp"></div>
        <div><label for="sg-cost">Cost (optional)</label><input id="sg-cost" name="cost" maxlength="60" placeholder="e.g. Free, $199"></div>
      </div>
      <div class="row2">
        <div><label for="sg-track">Credential track</label><select id="sg-track" name="track">
          ${credentials.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}<option value="">Not sure</option></select></div>
        <div><label for="sg-role">Core or elective?</label><select id="sg-role" name="role">
          <option value="elective">Elective</option><option value="core">Core</option><option value="">Not sure</option></select></div>
      </div>
      <label for="sg-notes">Why it’s valuable (optional)</label><textarea id="sg-notes" name="notes" maxlength="1000"></textarea>
      <p class="form-error" id="sg-error" role="alert" hidden></p>
      <div class="actions"><button type="button" class="btn ghost" data-cancel>Cancel</button><button type="submit" class="btn primary">Send suggestion</button></div>
    </form>`);
  const form = m.querySelector('#sg-form');
  const showErr = msg => { const el = form.querySelector('#sg-error'); el.textContent = msg; el.hidden = !msg; };
  form.addEventListener('submit', e => {
    e.preventDefault();
    const url = form.url.value.trim();
    if (!form.name.value.trim()) return showErr('Enter the course name.');
    if (!/^https?:\/\/\S+\.\S+$/i.test(url)) return showErr('Enter the course’s web address, starting with https://');
    busy(form.querySelector('button[type=submit]'), async () => {
      try {
        const r = await suggestCourse({ name: form.name.value.trim(), url, provider: form.provider.value.trim(), cost: form.cost.value.trim(),
          credential_type_id: form.track.value || null, role: form.role.value || null, notes: form.notes.value.trim() });
        if (!r.ok) return showErr(r.message);
        closeModal(); toast('Thanks! HETMA will review your suggestion.'); done();
      } catch (err) { showErr(err.message); }
    });
  });
}
