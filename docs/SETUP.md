# Setting up the HEx Credential on Cloudflare

Everything runs in **Community@hetma.org's Cloudflare account** (sign in as regionalgroups@hetma.org, a super admin there, and switch to that account): one Worker (pages + API), a D1 database, an R2 bucket for certificates and an hourly job. Deploys happen on Cloudflare from GitHub, so nothing needs installing on your computer. Anything marked **secret** is typed only into Cloudflare or Mighty, never into chat, email or GitHub.

## 1. Database (done Dec 2, 2026)

Cloudflare → Storage & databases → D1 → `hex-credential` (ID `10e67e7c-337c-429b-b099-ef096f0788b2`, already in `wrangler.jsonc`). Its tables and the starting list of areas are created automatically on the first deploy (`migrations/`).

## 2. File storage (R2)

1. Cloudflare → Storage & databases → **R2 Object Storage**. If asked, choose **Add R2 subscription to my account** ($0 a month; billed to the card on file only beyond 10 GB and the free operations).
2. **Create bucket** → name `hex-credential-certificates` → location Automatic → Create. Leave public access **off**.

## 3. Deploys from GitHub

1. Cloudflare → Compute → **Workers & Pages** → Create → **Import a repository** → GitHub → pick `JALCIT/HETMA_HEX_Credential` (approve the Cloudflare GitHub app for that repo if asked).
2. Settings:
   - Project name: `hex-credential`
   - Build command: `npm run build`
   - Deploy command: `npx wrangler d1 migrations apply hex-credential --remote && npx wrangler deploy`
   - Branch: `main`
3. Save. Every push to `main` then builds, applies any new database migrations and deploys.

## 4. Secrets

Cloudflare → Workers & Pages → `hex-credential` → Settings → **Variables and secrets** → Add → type **Secret**. Use type Secret, not Text: every deploy from GitHub replaces Text variables with the list in `wrangler.jsonc`, so a key saved as Text disappears on the next push and sign-in says "Mighty sign-in is not configured yet."

| Name | Value |
|---|---|
| `MIGHTY_CLIENT_SECRET` | Mighty → Integrations → OAuth Applications → "HETMA Credential (test)" (**secret**) |
| `MIGHTY_ADMIN_API_KEY` | Mighty → Integrations → Admin API (**secret**) |

Everything else (`APP_URL`, network, client ID, plans, `BOOTSTRAP_MIGHTY_ID`) is in `wrangler.jsonc` and isn't secret. Mighty badge IDs (one per credential) are set in the app: Admin → Credentials → Edit (super admins).

## 5. Mighty sign-in return address

Mighty → Integrations → OAuth Applications → "HETMA Credential (test)" → Redirect URIs → add
`https://hex-credential.hetma.workers.dev/auth/callback`

## 6. First sign-in

Open https://hex-credential.hetma.workers.dev and sign in with your HETMA community account. The member in `BOOTSTRAP_MIGHTY_ID` (Dustin, `10023397`) becomes the first super admin automatically, and only while there is no super admin. Add other staff from **Admin → Team** after they've signed in once.

## 7. Later: hex.hetma.org

The hetma.org domain was added to Cloudflare under *Community@hetma.org's Account* (Nov 20, 2026) but isn't active (its nameservers are still at GoDaddy). Before anyone switches the nameservers:

- add `community.hetma.org` (the Mighty community) to the Cloudflare DNS records, copied from GoDaddy, **DNS only**;
- set the Microsoft 365 records (`autodiscover`, `msoid`, `lyncdiscover`, `sip`) to **DNS only**;
- check every other record against GoDaddy.

The domain is already in the same account as the Worker. Once it's active: add `"routes": [{ "pattern": "hex.hetma.org", "custom_domain": true }]` to `wrangler.jsonc`, set `APP_URL` to `https://hex.hetma.org`, add `https://hex.hetma.org/auth/callback` in Mighty, and push.

## Test checklist

- [ ] Sign-in works and shows your name and tier (General or Higher Ed Hub). **Admin** appears in the top bar.
- [ ] Upload a certificate for a HEx Basic course: it shows **Uploaded**, and **View** opens the file in a new tab.
- [ ] Under AVIXA credentials, upload proof of a CTS with its expiry date: CTS 1 and Quick Start show **Covered by CTS**.
- [ ] With a test member account, finish HEx Basic (all core courses + 4 electives): it's earned, the **HEx Credential** badge appears on that member's Mighty profile, and the public page shows **Active**.
- [ ] As an admin, revoke one of that member's uploads: the badge disappears in Mighty, the public page says **no longer active**, and the member sees your reason.
- [ ] Restore it: the badge comes back.
- [ ] In a private window, use **New to HETMA? Join free** with a brand-new email: after joining you land back on the site signed in.
- [ ] Try it on a phone.

## Troubleshooting

- **Logs:** Cloudflare → Workers & Pages → `hex-credential` → **Logs** (failed sign-ins log the step and Mighty's reason).
- **Data:** Cloudflare → D1 → `hex-credential` → **Console** runs SQL directly (e.g. `select full_name, mighty_member_id from users;`).
