# Security notes

The site and its API are one Cloudflare Worker on one origin (`https://hex-credential.hetma.workers.dev`, later `https://hex.hetma.org`). The database (D1) and certificate store (R2) are reachable only through the Worker, so **every rule is enforced in the Worker's code** (`worker/`), and every rule has an integration test (`tests/integration/`).

## Sign-in (Mighty OAuth)

- Confidential client, Authorization Code + PKCE (S256), `client_secret_post`, scope `read:userinfo` only. Backend-for-frontend: the browser never sees a Mighty code exchange or a Mighty token.
- `GET /auth/start` creates a random `state`, PKCE verifier and nonce. State and verifier are stored in `oauth_transactions`; the nonce goes in an `HttpOnly; Secure; SameSite=Lax; Path=/auth` cookie named after the state (parallel tabs don't collide) and only its SHA-256 is stored. Starting sign-in is rate-limited per network address (30 per 10 minutes), so no one can use it up for everyone else.
- `GET /auth/callback` requires `iss` equal to `https://community.hetma.org` (RFC 9207), a state that exists, is under 15 minutes old and is deleted as it's read (single use), and the cookie nonce matching the stored hash. **Login CSRF:** a callback link replayed into another browser has no nonce cookie and is refused.
- Mighty access/refresh tokens are used once to read `me { resourceId name }`, then revoked. They're never stored.
- Accounts are keyed by Mighty member ID only (`users.mighty_member_id`, unique). There is no email, password or sign-up path at all.
- A fresh session is created on every sign-in (any previous one is deleted). The session cookie is `__Host-hex_session`: random 256-bit token, `HttpOnly; Secure; SameSite=Lax; Path=/`, 30 days. Only its SHA-256 is stored (`sessions`). Signing out deletes it.
- The first super admin is the member named in `BOOTSTRAP_MIGHTY_ID`, and only while there is no super admin.

## API

- Every route is declared in `worker/index.js` as `public`, `user` or `staff`; handlers re-check finer rules (super admin only, own data only).
- Every state-changing request must carry an `Origin` header equal to the site's own origin (on top of SameSite cookies). Cross-site requests get 403.
- All SQL uses bound parameters. Business errors return `{ ok:false, error, message }` without internals; Mighty error details go to the audit log, not to members.
- Members see only their own profile, uploads and credential, never the staff note on why uploads were paused.
- Admins can't review or pause their own uploads; super admins can review their own (audited as `self_review`). The last super admin can't be removed (checked inside the same statement, so two demotions at once can't both succeed).
- Every staff action and every change to credentials, courses, AVIXA coverage and providers is written to `audit_log`. Only super admins can change a credential's Mighty badge or delete courses and providers.
- D1's free plan allows 50 queries per request: credential re-checks load the program and uploads in a fixed number of queries, work out status in the Worker (`worker/lib/rules.js`), and write changes in at most three statements however many members changed. Badge updates after program changes are limited to one per request; the scheduled job (every 15 minutes) finishes the rest, five members per run.

## Files

- R2 bucket `hex-credential-certificates`, private (no public access). Keys are `<user id>/<random uuid>.<pdf|png|jpg>`, chosen by the Worker.
- Uploads are for an active course or an AVIXA credential (CTS, CTS-D, CTS-I, ANP). AVIXA proof needs an expiry date that hasn't passed, and stops counting when it expires.
- Uploads: 10 MB limit (checked on `Content-Length` before storing), PDF/PNG/JPG only, the type must match the file's first bytes (checked on the stored object; mismatches are deleted), 20 per 10 minutes and 60 per day per member, refused when uploads are paused.
- `GET /api/files/:id` serves a file only to its owner or HETMA staff (others get 404), with its whitelisted type, `nosniff`, `no-store` and a restrictive CSP.
- The public credential page never exposes files, Mighty IDs, contact details, AVIXA proof or revoke reasons. Staff notes on courses are never sent to members.

## Hosting

- Static pages get a strict CSP from `public/_headers` (`script-src 'self'`, `connect-src 'self'`, `frame-ancestors` limited to the HETMA community on Mighty: community.hetma.org, *.mn.co, *.mightynetworks.com), HSTS, nosniff and a strict referrer policy.
- Secrets (`MIGHTY_CLIENT_SECRET`, `MIGHTY_ADMIN_API_KEY`) live only in Cloudflare → Worker → Settings → Variables and secrets, entered by the owner. Nothing secret is in the repository.
- `worker/routes/testhooks.js` (raw SQL for local tests) answers only when `TEST_HOOKS=on` **and** the site address is `http://127.0.0.1`/`localhost` **and** a custom header is present. None of these can be true on Cloudflare.

## Known risks

- Honor system: a determined member can upload a fake certificate. Mitigations are the attestation, random spot-checks, revocation (which removes the badge) and the audit trail.
- Badge sync depends on Mighty's Admin API. Failures are recorded (`badge_error`, audit log), retried by the scheduled job and retryable from Admin → Members.

## Embedded in the HETMA community (Mighty)

- Only the community's own origins may frame the site (CSP `frame-ancestors`), so other sites can't clickjack it. The sign-in popup's last page has `frame-ancestors 'none'`, `no-store` and `no-referrer`.
- Mighty's sign-in can't run in a frame, so the embedded page opens it in a popup with a random channel. The popup's last page posts the new session token only to a window on this site's own origin (`postMessage` target origin), and the embedded page accepts it only from that popup, on that origin, with that channel. The usual sign-in checks (state, PKCE, issuer, the per-browser nonce cookie against login CSRF) all still apply.
- Inside the frame the token is kept in the page's storage and sent as `Authorization: Bearer` (browsers block third-party cookies). It is the same 30-day session as the cookie (only its hash is stored); signing out deletes it on the server and in the page. Bearer requests still pass the same-origin check for changes.
