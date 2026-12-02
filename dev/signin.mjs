// Signs in through the local Worker + mock Mighty exactly like a browser would
// (manual redirects, cookies kept). Used by the demo seed and the tests.
export const APP = process.env.APP_URL_LOCAL || 'http://127.0.0.1:8787';
export const MIGHTY = 'http://127.0.0.1:54400';

const cookiesFrom = res => (res.headers.getSetCookie?.() || []).map(c => c.split(';')[0]);
export const cookieValue = (jar, name) => jar.find(c => c.startsWith(`${name}=`))?.slice(name.length + 1) ?? null;

/** Runs the whole sign-in. Returns { cookie, location, jar } (cookie = "hex_session=..."). */
export async function signIn(memberId, { mode = 'signin', jar = [] } = {}) {
  const start = await fetch(`${APP}/auth/start?mode=${mode}`, { redirect: 'manual' });
  jar = [...jar, ...cookiesFrom(start)];
  let authorize = new URL(start.headers.get('location'));
  if (mode === 'join') authorize = new URL(authorize.searchParams.get('from'));
  authorize.searchParams.set('member', String(memberId));
  const approved = await fetch(authorize, { redirect: 'manual' });
  const callback = approved.headers.get('location');
  const done = await fetch(callback, { redirect: 'manual', headers: { cookie: jar.join('; ') } });
  const set = cookiesFrom(done);
  const session = set.find(c => c.startsWith('hex_session=') && c.length > 'hex_session='.length);
  return { cookie: session || null, location: done.headers.get('location'), jar: [...jar, ...set], callback };
}
