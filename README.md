# HEx Credential

Members of the HETMA community sign in with their Mighty account and earn **stackable HEx credentials**: **HEx Basic** first, then **HEx Networking** and **HEx Audio**. Each credential needs every one of its core courses plus 12 hours of electives from an approved list. Members upload the certificate for each course. A current AVIXA **CTS, CTS-D or CTS-I** meets all of HEx Basic and an **ANP** meets all of HEx Networking (after Basic); AVIXA credentials can also cover single courses, and each one adds its own badge to the member's Mighty profile while it's current. Each HEx credential earned is a badge on the member's Mighty profile plus a public credential page they can add to LinkedIn. It runs on an **honor system**: uploads count as soon as the member confirms they're genuine. HETMA admins can spot-check, verify, revoke, restore and pause uploads, and every action is audited.

Live at **https://hex-credential.hetma.workers.dev** (Cloudflare; moving to hex.hetma.org once the hetma.org DNS move is finished). Setup: **[docs/SETUP.md](docs/SETUP.md)** · security: [docs/SECURITY.md](docs/SECURITY.md) · working with Claude: [CLAUDE.md](CLAUDE.md).

Wording: always "credential" or "HEx Credential", never "certification" or "certified". The files members upload from vendors are "certificates".

## How it works

Everything is one **Cloudflare Worker** on one address:

| Piece | What it does |
|---|---|
| Mighty (community.hetma.org) | Source of truth for who people are and their membership tier (General / Higher Ed Hub). Shows one badge per credential. |
| `worker/lib/mighty.js` | "Sign in with Mighty" at `/auth/start` and `/auth/callback`: OAuth 2.0 + PKCE as a confidential client. Finds or creates the member's account (keyed by Mighty member ID only), reads their tier, revokes Mighty's tokens and starts a session cookie. Also keeps the Mighty badge in line with the credential. |
| `worker/routes/` | The JSON API: member (`/api/me`, uploads, files), public credential page, admin. Every route checks the caller. |
| D1 (`migrations/`) | Credentials, courses (core/elective per credential, courses accepted instead), AVIXA coverage, uploads, credential status, staff roles, sessions, audit log. |
| R2 | Private certificate files, served only to their owner and staff. |
| `worker/lib/rules.js` | The credential rules as one pure function (unit tested): core requirements, electives, no double-counting within a credential, AVIXA coverage, prerequisites. |
| `src/` (Vite + vanilla JS) | The pages: sign-in, member dashboard, admin workspace, public credential page. |
| Scheduled job (every 15 min) | Re-checks credentials (expired uploads and AVIXA proof), finishes Mighty badge updates, clears old sign-in records. |

A credential is **active** when every core course is done (the course itself, a course accepted instead of it, a higher-level course that also counts as it, e.g. Q-SYS Level Two counts Level One, or an AVIXA credential that covers it), enough electives are done that aren't already used for a core course in that credential, and its prerequisite (HEx Basic) is active. One upload counts toward every credential that uses the course. When that stops being true (an upload revoked or expired, AVIXA proof expired, or the requirements changed) it becomes **inactive** and its badge is removed.

## Screens

- `#/signin`: Sign in with your HETMA community account / New to HETMA? Join free
- `#/me`: progress for each credential, AVIXA credentials (upload proof with its expiry date), one row per core course and elective (upload, view, status, HETMA's note on revoked uploads), earned credentials with links and LinkedIn instructions
- `#/admin/uploads`: filter (Not checked / Verified / Revoked / All), search, **Random spot-check**, review dialog (open file, verify, revoke with reason, restore, pause uploads)
- `#/admin/members`: tier, uploads, each credential's status and Mighty badges, retry badges, pause uploads
- `#/admin/credentials`: per credential, move courses between **core** and **elective** (or remove/add them), set the courses **accepted instead** of a core course, click a course's **AVIXA** cell to pick which of CTS / CTS-D / CTS-I / ANP cover it, electives needed, prerequisite, and (super admins) the Mighty badge ID
- `#/admin/suggestions`: courses members suggested from the bottom of their page ("Notice a valuable course missing?"): website, name, provider, cost, track and core/elective. **Add course** opens the course form filled in and links it; **Not adding** leaves a note the member sees; **Delete** removes a suggestion (audited). Members see only their own suggestions and can withdraw one while it's under review.
- `#/admin/courses`: add and edit courses and providers, where each course counts, and which AVIXA credentials cover it; (super admins) delete. Courses with uploads are hidden instead of deleted. Every change re-checks all credentials and updates Mighty badges
- `#/admin/team`: super admins add or remove admins
- `#/admin/audit`: every staff action and setup change
- `#/c/<slug>`: public credential page (name, which credential, date, courses, status; never files, contact details or reasons)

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
| Jordan Rivera | 1001 | Higher Ed Hub, holds AVIXA CTS, HEx Basic in progress (AV Associate + 2 electives to go) |
| Priya Shah | 1002 | General, HEx Basic earned, Networking and Audio started |
| Sam Newmember | 1003 | No account yet (first sign-in creates it) |

## Tests

```bash
npm test                  # unit: credential rules, course status, file checks, PKCE, cookies, tier mapping
npm run stack:start && npm run test:integration   # 57 tests against the real Worker
npm run stack:start && npm run test:e2e           # 10 Playwright tests, phone + desktop (set CHROMIUM_PATH if needed)
```

Integration tests cover sign-in (PKCE, issuer check, single-use state, login CSRF, cancel, join, first super admin), sessions (hashed, sign-out, expiry), cross-site request refusal, upload validation (attestation, provider/dates/area, file type by first bytes), file access (owner/staff only), credentials earned/ended (core + electives, AVIXA coverage, courses accepted instead, higher levels counting lower ones, no double-counting, HEx Basic prerequisite, revoke, expiry, program changes, scheduled job), the public page, admin verify/revoke/restore with reasons and audit, self-review rules, the last super admin, credential and course management (core/elective moves, alternatives, coverage, “also counts as”, delete or hide), course suggestions from members (validated, rate limited, add or decline),, per-credential badges through Mighty, and the test hooks staying closed. GitHub Actions can run everything on each push: move `ci/ci.yml` to `.github/workflows/ci.yml`.

## Known limitations

- Membership tier refreshes at each sign-in. Mighty webhooks could keep it current between sign-ins; not built yet.
- No PDF certificate or email; the public page is the shareable proof.
- Elective hours come from each course's planning hours; a course without hours adds 0 hours until an admin sets them.
- Re-checking every member runs in the Worker (about 0.03 ms of CPU per member). Cloudflare's free plan allows 10 ms per request, so past a few hundred members with uploads, switch to Workers Paid ($5/month).
- Members can't delete their own uploads (by design, for the audit trail); admins revoke instead.
- The join hand-off passes a return address (`from=`) to the community join page. If Mighty ignores it, new members land in the community and need to come back and press Sign in.
