// Running inside the HETMA community (an embed on a Mighty page)? Browsers block this
// site's cookies there, so the embedded site signs in through a popup and keeps its
// session token in its own storage, sent as "Authorization: Bearer …". Outside an embed
// nothing changes: the HttpOnly cookie does the work.
const KEY = 'hex-session';

export const embedded = (() => {
  try { if (window.self !== window.top) return true; } catch { return true; }
  try { return new URLSearchParams(location.search).has('embed'); } catch { return false; }
})();

export function sessionToken() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (s && /^[A-Za-z0-9_-]{43}$/.test(s.session) && Number.isFinite(s.expiresAt) && s.expiresAt > Date.now()) return s.session;
    if (s) localStorage.removeItem(KEY);
  } catch { /* storage blocked: cookie-only */ }
  return null;
}
export function saveSession(session, expiresAt) {
  try { localStorage.setItem(KEY, JSON.stringify({ session, expiresAt })); return true; } catch { return false; }
}
export function clearSession() {
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
}

const randomChannel = () => {
  const b = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/**
 * Sign in through a popup (embedded site). Resolves { welcome } once the popup hands
 * back a session; rejects with a readable message if it's blocked, closed or fails.
 */
export function popupSignIn(mode = 'signin') {
  const channel = randomChannel();
  const popup = window.open(`/auth/start?mode=${mode === 'join' ? 'join' : 'signin'}&popup=${channel}`, 'hex-signin', 'popup,width=540,height=740');
  if (!popup) return Promise.reject(new Error('The sign-in window was blocked. Allow pop-ups for this site, or open the full site.'));
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const done = (err, value) => { clearInterval(timer); window.removeEventListener('message', onMessage); err ? reject(err) : resolve(value); };
    function onMessage(e) {
      if (e.origin !== location.origin || e.source !== popup || e.data?.type !== 'hex-auth' || e.data.channel !== channel) return;
      if (e.data.error) return done(new Error('Sign-in didn’t finish. Please try again.'));
      if (!/^[A-Za-z0-9_-]{43}$/.test(e.data.session || '') || !Number.isFinite(e.data.expiresAt)) return done(new Error('Sign-in couldn’t be confirmed. Please try again.'));
      saveSession(e.data.session, e.data.expiresAt);
      try { popup.close(); } catch { /* ignore */ }
      done(null, { welcome: Boolean(e.data.welcome) });
    }
    window.addEventListener('message', onMessage);
    const timer = setInterval(() => {
      if (popup.closed) done(new Error('The sign-in window was closed before sign-in finished.'));
      else if (Date.now() - started > 10 * 60 * 1000) { try { popup.close(); } catch { /* ignore */ } done(new Error('Sign-in took too long. Please try again.')); }
    }, 500);
  });
}
