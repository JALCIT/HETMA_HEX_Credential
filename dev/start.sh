#!/usr/bin/env bash
# Local stack: the real Worker (wrangler dev, with local D1 + R2) on :8787 and a
# mock of Mighty on :54400. Resets the local database and files every run, then
# loads demo members. No Cloudflare account needed.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
mkdir -p .wrangler
bash dev/stop.sh >/dev/null 2>&1 || true

VITE_APP_ENV=development npx vite build --logLevel warn
rm -rf .wrangler/state

# Local-only settings (override wrangler.jsonc). Never used on Cloudflare.
cat > .dev.vars <<VARS
APP_URL=http://127.0.0.1:8787
MIGHTY_ISSUER=http://127.0.0.1:54400
MIGHTY_API_BASE=http://127.0.0.1:54400
MIGHTY_JOIN_URL=http://127.0.0.1:54400/users/onboarding/plans
MIGHTY_NETWORK=local
MIGHTY_CLIENT_ID=local-client-id
MIGHTY_CLIENT_SECRET=local-client-secret
MIGHTY_ADMIN_API_KEY=local-admin-key
MIGHTY_BADGE_ID=777
BOOTSTRAP_MIGHTY_ID=1004
TEST_HOOKS=on
SIGNIN_LIMIT=${SIGNIN_LIMIT:-100000}
VARS

npx wrangler d1 migrations apply hex-credential --local > .wrangler/migrate.log 2>&1 || { cat .wrangler/migrate.log; exit 1; }

nohup node dev/mock-mighty.mjs > .wrangler/mock-mighty.log 2>&1 &
echo $! > .wrangler/mock.pid
nohup npx wrangler dev --port 8787 --ip 127.0.0.1 --test-scheduled > .wrangler/dev.log 2>&1 &
echo $! > .wrangler/dev.pid

for i in $(seq 1 90); do
  grep -aq "Ready on http://127.0.0.1:8787" .wrangler/dev.log 2>/dev/null && curl -sf http://127.0.0.1:54400/health >/dev/null 2>&1 && break
  grep -aq "ERROR" .wrangler/dev.log 2>/dev/null && break
  sleep 1
done
grep -aq "Ready on http://127.0.0.1:8787" .wrangler/dev.log || { echo "Worker didn't start:"; tail -30 .wrangler/dev.log; exit 1; }

[ "${1:-}" = "--empty" ] || node dev/seed-demo.mjs
echo "Local stack ready: site + API http://127.0.0.1:8787  ·  mock Mighty http://127.0.0.1:54400  ·  hot reload: npm run dev (http://127.0.0.1:5173)"
