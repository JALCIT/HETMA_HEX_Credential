# HEx Credential

Members of the HETMA community sign in with their Mighty account, upload training certificates from approved providers across the HETMA competency areas, and earn the **HEx Credential**: a badge on their Mighty profile plus a public credential page they can add to LinkedIn. It runs on an **honor system**: uploads count as soon as the member confirms they're genuine. HETMA admins can spot-check, verify, revoke, restore and pause uploads, and every action is audited.

Live at **https://hex-credential.hetma.workers.dev** (Cloudflare; moving to hex.hetma.org once the hetma.org DNS move is finished). Setup: **[docs/SETUP.md](docs/SETUP.md)** · security: [docs/SECURITY.md](docs/SECURITY.md) · working with Claude: [CLAUDE.md](CLAUDE.md).

Wording: always "credential" or "HEx Credential", never "certification" or "certified". The files members upload from vendors are "certificates".

## How it works

Everything is one **Cloudflare Worker** on one address:

| Piece | What it does |
|---|---|
| Mighty (community.hetma.org) | Source of truth for who people are and their membership tier (General / Higher Ed Hub). Also shows the badge. |
| `worker/lib/mighty.js` | "Sign in with Mighty" at `/auth/start` and `/auth/callback`: OAuth 2.0 + PKCE as a confidential client. Finds or creates the member's account (keyed by Mighty member ID only), reads their tier, revokes Mighty's tokens and starts a session cookie. Also keeps the Mighty badge in line with the credential. |
| `worker/routes/` | The JSON API: member (`/api/me`, uploads, files), public credential page, admin. Every route checks the caller. |
| D1 (`migrations/`) | Uploads, credential status, areas, providers, staff roles, sessions, audit log. |
| R2 | Private certificate files, served only to their owner and staff. |
| `src/` (Vite + vanilla JS) | The pages: sign-in, member dashboard, admin workspace, public credential page. |
| Hourly job | Re-checks credentials (expired uploads), finishes Mighty badge updates, clears old sign-in records. |

The credential is **active** when every active, required competency area has at least one upload that isn't revoked or expired. When that stops being true it becomes **inactive** and the badge is removed.

## Screens

- `#/signin`: Sign in with your HETMA community account / New to HETMA? Join free
- `#/me`: progress ring, one row per area (upload, view, status, HETMA's note on revoked uploads), credential link and LinkedIn instructions
- `#/admin/uploads`: filter (Not checked / Verified / Revoked / All), search, **Random spot-check**, review dialog (open file, verify, revoke with reason, restore, pause uploads)
- `#/admin/members`: tier, areas done, credential and Mighty badge status, retry badge, pause uploads
- `#/admin/areas`: add, edit and (super admins) delete competency areas and providers; required/optional; approved providers per area. Anything with uploads is hidden instead of deleted. Every change re-checks all credentials and updates Mighty badges
- `#/admin/team`: super admins add or remove admins
- `#/admin/audit`: every staff action and setup change
- `#/c/<slug>`: public credential page (name, date, areas, status; never files, contact details or reasons)

## Local development (no Cloudflare account needed)

Requirements: Node 20+.

```bash
npm install
npm run stack:start   # builds the site, fresh local D1 + R2, the real Worker on :8787, mock Mighty on :54400, demo members
npm run dev           # optional: hot-reloading pages on :5173 (API forwarded to :8787)
npm run stack:stop
```

"Sign in" locally shows a mock of Mighty where you pick a member:

| Mock member | Mighty ID | Demo state |
|---|---|---|
| Alex Kim | 1004 | Super admin |
| Jordan Rivera | 1001 | Higher Ed Hub, 7 of 10 areas uploaded |
| Priya Shah | 1002 | General, credential earned |
| Sam Newmember | 1003 | No account yet (first sign-in creates it) |

## Tests

```bash
npm test                  # unit: progress rules, file checks, PKCE, cookies, tier mapping
npm run stack:start && npm run test:integration   # 39 tests against the real Worker
npm run stack:start && npm run test:e2e           # 7 Playwright tests, phone + desktop (set CHROMIUM_PATH if needed)
```

Integration tests cover sign-in (PKCE, issuer check, single-use state, login CSRF, cancel, join, first super admin), sessions (hashed, sign-out, expiry), cross-site request refusal, upload validation (attestation, provider/dates/area, file type by first bytes), file access (owner/staff only), credential earn/end (revoke, expiry, area changes, hourly job), the public page, admin verify/revoke/restore with reasons and audit, self-review rules, the last super admin, area/provider management (delete or hide), badge add/remove through Mighty, and the test hooks staying closed. GitHub Actions can run everything on each push: move `ci/ci.yml` to `.github/workflows/ci.yml`.

## Known limitations

- Membership tier refreshes at each sign-in. Mighty webhooks could keep it current between sign-ins; not built yet.
- No PDF certificate or email; the public page is the shareable proof.
- Members can't delete their own uploads (by design, for the audit trail); admins revoke instead.
- The join hand-off passes a return address (`from=`) to the community join page. If Mighty ignores it, new members land in the community and need to come back and press Sign in.
