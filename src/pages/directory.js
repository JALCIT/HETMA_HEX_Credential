// Directory: who holds each HEx credential and each AVIXA credential. Signed-in
// members only (the Worker checks). A member appears once per credential they hold.
import { loadDirectory } from '../api.js';
import { shell } from '../shell.js';
import { esc, icon } from '../lib/dom.js';
import { fmtDate, badgeSrc, avixaBadgeSrc } from '../lib/credential.js';

export async function renderDirectory(session) {
  const opts = { user: session.user, role: session.role };
  const main = shell('<p class="loading">Loading the directory…</p>', opts);
  let data;
  try { data = await loadDirectory(); } catch (e) { main.innerHTML = `<div class="notice error">${esc(e.message)}</div>`; return; }
  const { sections } = data;
  main.innerHTML = `
    <section class="card overview">
      <h1>Credential directory</h1>
      <p class="fine">HETMA members who hold each HEx credential, and members with a current AVIXA CTS, CTS-D, CTS-I or ANP. Someone with several credentials appears under each one. Only signed-in HETMA members can see this page.</p>
      <div class="table-wrap stats-wrap"><table class="data stats" aria-label="Credential totals">
        <thead><tr>${sections.map(s => `<th scope="col">${esc(s.name)}</th>`).join('')}</tr></thead>
        <tbody><tr>${sections.map(s => `<td class="num" data-label="${esc(s.name)}">${s.holders.length}</td>`).join('')}</tr></tbody></table></div>
      <div class="dir-tools">
        <input type="search" id="dir-search" placeholder="Search for a member" aria-label="Search for a member">
        <button class="btn small ghost" type="button" id="dir-open">Expand all</button>
        <button class="btn small ghost" type="button" id="dir-close">Collapse all</button>
      </div>
      <p class="fine" id="dir-count" aria-live="polite"></p>
    </section>
    ${sections.map(s => {
      const img = s.kind === 'hex' ? badgeSrc(s.key) : avixaBadgeSrc(s.key);
      return `<details class="card dir-section" data-section="${esc(s.key)}">
        <summary>${img ? `<img class="badge-sm" src="${esc(img)}" alt="" width="40" height="40">` : ''}
          <span class="dir-title"><b>${esc(s.name)}</b>${s.title ? ` <span class="fine">· ${esc(s.title)}</span>` : ''}</span>
          <span class="dir-count" data-n aria-label="${s.holders.length} holders">${s.holders.length}</span></summary>
        <ul class="rows dir-list">${s.holders.map(h => `<li class="row-item" data-name="${esc(h.name.toLowerCase())}">
          <span class="row-name">${s.kind === 'hex' && h.slug ? `<a href="#/c/${esc(h.slug)}">${esc(h.name)}</a>` : esc(h.name)}</span>
          <span class="meta">${s.kind === 'hex' ? `Earned ${fmtDate(h.since)}` : h.through ? `Through ${esc(h.through)}` : 'Current'}</span></li>`).join('')
          || '<li class="row-item fine dir-empty">No one yet.</li>'}
          <li class="row-item fine dir-nomatch" hidden>No one by that name.</li></ul>
      </details>`; }).join('')}`;

  const sectionsEl = [...main.querySelectorAll('.dir-section')];
  const count = main.querySelector('#dir-count');
  main.querySelector('#dir-open').addEventListener('click', () => sectionsEl.forEach(d => { d.open = true; }));
  main.querySelector('#dir-close').addEventListener('click', () => sectionsEl.forEach(d => { d.open = false; }));
  main.querySelector('#dir-search').addEventListener('input', e => {
    const q = e.target.value.trim().toLowerCase();
    const found = new Set();
    for (const d of sectionsEl) {
      const rows = [...d.querySelectorAll('li[data-name]')];
      let n = 0;
      for (const li of rows) { const hit = !q || li.dataset.name.includes(q); li.hidden = !hit; if (hit) { n++; found.add(li.dataset.name); } }
      d.querySelector('[data-n]').textContent = q ? `${n} of ${rows.length}` : rows.length;
      d.querySelector('.dir-nomatch').hidden = !q || n > 0 || !rows.length;
      d.hidden = Boolean(q) && n === 0;
      if (q) d.open = n > 0;
    }
    count.textContent = q ? (found.size ? `${found.size} member${found.size === 1 ? '' : 's'} match “${e.target.value.trim()}”.` : `No members match “${e.target.value.trim()}”.`) : '';
  });
}
