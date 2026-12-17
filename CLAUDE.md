# HEx Credential — project brief for Claude

Read this first in every session. Last updated: 2026-12-17.

## What this is

The HEx Credential site at **https://hex-credential.hetma.workers.dev** (hex.hetma.org later). HETMA community members sign in with their Mighty account (community.hetma.org), earn stackable credentials (HEx Basic, then HEx Networking and HEx Audio) by uploading vendor training certificates for each credential's core courses plus 12 elective hours. A current AVIXA CTS/CTS-D/CTS-I meets all of HEx Basic and ANP meets all of HEx Networking (prerequisite still applies); AVIXA credentials can also cover single courses. CTS-D or CTS-I proof also counts as CTS, including its badge (`designation_implies`). Members can upload a renewal (AVIXA proof or an expiring course certificate) at any time; the upload that lasts longest is shown. A higher-level course also counts the lower levels it requires (`course_implies`, followed in chains: Q-SYS Two → One, Dante 3 → 2 → 1, Netgear AV 3 → 2 → 1, Shure Pro Audio 3 → 2 → 1; Admin → Courses → Edit → Also counts as). Each HEx credential and each current AVIXA credential is a Mighty badge; HEx credentials also get a public credential page. Program source: HETMA's `HEX_Training_Resources.xlsx` (Dec 2026), seeded by migration 0003; admins change it in Admin → Credentials / Courses. Honor system: uploads count once the member attests they're genuine; admins audit, verify and revoke.

Runs entirely on **Cloudflare**: one Worker (site + API), D1 (database), R2 (certificate files), a cron every 15 minutes. Moved off Supabase + Vercel in December 2026 (Supabase's free plan kept pausing). The Event Passport is still on Supabase, so merging the two later means porting one of them.

- **Owner:** Dustin Myers. Repo: `JALCIT/HETMA_HEX_Credential`, local folder `HETMA_HEX_Credential` (GitHub Desktop). Dustin's PC can't install Node, so deploys happen on Cloudflare from GitHub (Workers Builds), never from his machine.
- **Brand:** navy `#143649`, lime `#E0F08A`, Barlow + Barlow Condensed.
- **Wording:** "credential" / "HEx Credential". Never "certification" or "certified". Vendor documents are "certificates".
- **Cloudflare:** account "Community@hetma.org's Account" (`86c34e4861792260a1edd7f2d3cc21f0`; also holds the hetma.org zone and the `hetma.workers.dev` subdomain with other HETMA Workers). Dustin signs in as regionalgroups@hetma.org, a super admin there. **Never change account-level settings (workers.dev subdomain, members, billing) without asking.** Worker `hex-credential`, D1 `hex-credential` (`10e67e7c-337c-429b-b099-ef096f0788b2`), R2 bucket `hex-credential-certificates` (all in `wrangler.jsonc`).
- **hetma.org DNS (Dec 2026):** the zone was added to Cloudflare under *Community@hetma.org's Account* on Nov 20 but is still `initializing` (nameservers at GoDaddy). Its imported records are missing `community.hetma.org` (Mighty) and proxy the Microsoft 365 records (autodiscover, msoid, lyncdiscover, sip), which must be DNS-only. Fix both before switching nameservers. The zone is in the same account as the Worker, so hex.hetma.org only needs the zone to become active.
- **Mighty:** OAuth app "HETMA Credential (test)" (Client ID `_KnqBPqFFhIgohk8Tjboodj6CB29shemC_F6fciCkN4`, redirect `https://hex-credential.hetma.workers.dev/auth/callback`); Network ID `6821587`; badges HEx Basic `25410134`, HEx Networking `25868625`, HEx Audio `25868631` (`credential_types.badge_id`), AVIXA badges in `designations.badge_id` (set by a super admin in Admin → Credentials); issuer `https://community.hetma.org`; plans General `1736546`, Higher Ed Hub `1819684`; Admin API base `https://api.mn.co/admin/v1/networks/{network}`. Sign-in identity is GraphQL `me { resourceId }` (`id` is a Relay global ID; `resourceId` is the Admin API member ID). Dustin is member `10023397` (`BOOTSTRAP_MIGHTY_ID`).

## Ground rules (non-negotiable)

1. **Never** ask for, print, commit or paste secrets (`MIGHTY_CLIENT_SECRET`, `MIGHTY_ADMIN_API_KEY`, Cloudflare tokens). They live only in Cloudflare → Worker → Settings → Variables and secrets, entered by the owner.
2. **Authorization lives in the Worker.** Every route in `worker/index.js` is `public`, `user` or `staff`; handlers re-check finer rules. A hidden button is never the only protection. Every new rule gets an integration test.
3. **Mighty tokens never reach the browser.** The Worker owns state, PKCE verifier and code exchange, revokes Mighty tokens after reading `me`, and sets its own session cookie. Never add an endpoint that accepts a Mighty authorization `code` from the browser ("token proxy" anti-pattern).
4. **Accounts are keyed by Mighty member ID only.** No email, no passwords, no other sign-up.
5. **Every staff action is audited** (`worker/lib/audit.js`), including credential, course, coverage and provider changes.
6. **Database changes = a new migration** in `migrations/` (`NNNN_name.sql`, next number). Never edit an applied migration. Deploys apply migrations automatically (`wrangler d1 migrations apply --remote`).
7. **Stay within D1's free-plan limit of 50 queries per request**: set-based SQL, `db.batch`, no per-member queries in a request (the scheduled job catches up badges). Rules run in JS (`worker/lib/rules.js`, ~0.03 ms CPU per member); keep it pure and fast.
8. State-changing API requests must be same-origin (checked in `worker/index.js`). Business errors return `{ ok:false, error, message }`.
9. Ask the owner before anything destructive on Cloudflare.

## Layout

- `worker/index.js` routes + scheduled job · `worker/lib/` (`mighty.js` sign-in/tier/badge, `session.js`, `rules.js` pure credential rules, `credential.js` loads data + records status, `audit.js`, `ratelimit.js`, `util.js`) · `worker/routes/` (`member.js`, `public.js`, `admin.js`, `testhooks.js` local-only)
- `migrations/0001_initial.sql` base schema · `0002` old placeholder areas (replaced) · `0003_stackable_credentials.sql` credentials, courses, AVIXA coverage + seed from the spreadsheet · `0004_avixa_grants_hours_badges.sql` AVIXA credentials meeting whole HEx credentials, elective hours, AVIXA badge state · `0005_course_implies.sql` “also counts as” links between course levels · `0008_ccna_networking_elective.sql` CCNA also a Networking elective · `0007_designation_implies.sql` CTS-D / CTS-I proof also counts as CTS (coverage, grants, badge) · `0006_course_suggestions.sql` courses members suggest (member page bottom → Admin → Suggestions; adding creates the course with `suggestion_id`)
- `src/main.js` router + sign-in page · `src/shell.js` · `src/api.js` fetch calls · `src/pages/` member, admin, public, directory (`#/directory`: holders of each HEx and AVIXA credential, signed-in members only; everyone is listed, no opt-out, by Dustin's choice) · `src/lib/credential.js` (pure, unit tested)
- `public/_headers` CSP and security headers for the pages
- `dev/start.sh` local stack (wrangler dev + `dev/mock-mighty.mjs` + `dev/seed-demo.mjs`), `dev/signin.mjs` shared sign-in driver

## Working on it

```bash
npm install
npm run stack:start      # fresh local D1/R2 + Worker on :8787 + mock Mighty + demo members
npm test && npm run test:integration && npm run stack:start && npm run test:e2e   # 29 unit, 61 integration, 16 e2e (e2e: set CHROMIUM_PATH to a full Chromium; the headless shell can't open PDF tabs)
```
Run `stack:start` before integration tests and again before e2e. `stack:start` prints "Worker didn't start" if the port is taken; run `npm run stack:stop` first.

## Open items

- Hours missing on 14 courses (they add 0 elective hours until set in Admin → Courses).
- AVIXA badges are live in Mighty: CTS `25873454`, CTS-D `25873465`, CTS-I `25873472`, ANP `25873477`.
- Confirm on real Mighty: Dustin's account shows no tier (likely: hosts aren't on a plan; sign-in logs the plan IDs); join page honours `from=`.
- **Embedding in Mighty (built Dec 17, same pattern as the HETMA Approved site):** pages allow `frame-ancestors` community.hetma.org, *.mn.co, *.mightynetworks.com (`public/_headers`). Inside a frame (or with `?embed=1`), sign-in opens a popup (`/auth/start?popup=<channel>`, migration 0009); its last page (`public/popup-done.js`) posts the session token to the opener (same origin, matched by channel), which keeps it in localStorage and sends `Authorization: Bearer` (browsers block this site's cookies inside Mighty). Certificates open from a blob. Outside a frame nothing changes (HttpOnly cookie). In Mighty: a Page → Add embed → iframe to the site, tick "This embed uses a Mighty OAuth application"; Mighty's phone apps open it in their in-app browser (works because the OAuth redirect host is this site).
- Not built: Mighty webhooks for tier changes, PDF credential or email.
