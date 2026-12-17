// HEx Credential — app shell and router (hash routes, no framework).
//   #/            -> your progress (or sign-in when signed out)
//   #/signin      -> Sign in with Mighty / Join HETMA (and sign-in errors)
//   #/me          -> member dashboard
//   #/directory   -> credential holders, for signed-in members
//   #/admin/:tab  -> HETMA staff (uploads, members, credentials, courses, team, audit)
//   #/c/:slug     -> public credential page (no sign-in)
// Sign-in itself happens at /auth/start and /auth/callback on the Worker, which
// sets a session cookie and sends the browser back to #/me.
import '@fontsource/barlow/400.css';
import '@fontsource/barlow/500.css';
import '@fontsource/barlow/600.css';
import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/700.css';
import './styles.css';
import { getSession, startMightySignIn, whenSignedOut } from './api.js';
import { shell, go, parseHash } from './shell.js';
import { config } from './config.js';
import { esc, icon } from './lib/dom.js';
import { embedded } from './lib/embed.js';
import { SIGNIN_ERRORS } from './lib/credential.js';
import { renderMember } from './pages/member.js';
import { renderAdmin } from './pages/admin.js';
import { renderPublic } from './pages/public.js';
import { renderDirectory } from './pages/directory.js';

function renderSignIn(params) {
  const err = params.get('error');
  const local = config.appEnv === 'development';
  shell(`
    <section class="hero">
      <p class="eyebrow">HEx Credential</p>
      <h1>Show the training behind your work.</h1>
      <p class="lede">Earn HEx Basic, then add HEx Networking and HEx Audio. Upload certificates from approved training courses (or show your AVIXA CTS, CTS-D, CTS-I or ANP), and each credential you complete becomes a badge on your community profile and a page you can add to LinkedIn.</p>
      <div class="notice error" role="alert" id="signin-error" hidden></div>
      ${err ? `<div class="notice error" role="alert">${icon('info')}<span>${esc(SIGNIN_ERRORS[err] || 'Sign-in didn’t finish. Try again.')}</span></div>` : ''}
      <div class="signin-actions">
        <button type="button" class="btn primary big" id="signin-mighty" data-mode="signin">Sign in with your HETMA community account</button>
        <button type="button" class="btn ghost big" id="join-hetma" data-mode="join">New to HETMA? Join free</button>
      </div>
      <p class="fine">${embedded ? 'Sign-in opens in a small window. ' : ''}You sign in on community.hetma.org, HETMA’s community on Mighty. This site only learns your member ID and name, and never sees your password.${local ? ' <b>Local mode:</b> sign-in uses a mock of Mighty.' : ''}</p>
    </section>
    <section class="how">
      <div><span class="step">1</span><h3>Train</h3><p>Complete the core courses and electives for a credential, from manufacturers and training providers.</p></div>
      <div><span class="step">2</span><h3>Upload</h3><p>Upload each certificate and confirm it’s genuine. It counts right away.</p></div>
      <div><span class="step">3</span><h3>Share</h3><p>Earn each credential and share its public page. HEx Basic comes first.</p></div>
    </section>`);
  document.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', async () => {
    b.disabled = true;
    try {
      const r = await startMightySignIn(b.dataset.mode); // resolves only inside the HETMA community (popup sign-in)
      go(r?.welcome ? '/me?welcome=1' : '/me');
    } catch (e) {
      b.disabled = false;
      const box = document.getElementById('signin-error');
      box.innerHTML = `${icon('info')}<span>${esc(e.message)} <a href="/#/me" target="_blank" rel="noopener">Open the full site ↗</a></span>`;
      box.hidden = false;
    }
  }));
}

async function route_() {
  const { parts, params } = parseHash();
  const [first, second] = parts;
  if (first === 'c') return renderPublic(second);
  if (first === 'auth') return go('/signin?error=link'); // old sign-in links
  let session = null;
  try { session = await getSession(); }
  catch { shell('<div class="notice error" role="alert">Can’t reach the server. Check your connection and try again.</div>'); return; }
  if (first === 'signin' || !session) return renderSignIn(params);
  if (first === 'admin') return renderAdmin(session, second || 'uploads');
  if (first === 'directory') return renderDirectory(session);
  return renderMember(session, params);
}

window.addEventListener('hashchange', route_);
whenSignedOut(() => { if (!location.hash.startsWith('#/c/') && !location.hash.startsWith('#/signin')) go('/signin'); });
route_();
