#!/usr/bin/env bash
# Stops the local stack: wrangler dev (and the workerd processes it starts) and the
# mock of Mighty. Only touches processes started from this project folder.
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
rm -f "$ROOT/.wrangler/dev.pid" "$ROOT/.wrangler/mock.pid"
pkill -f "$ROOT/node_modules/.bin/wrangler dev" 2>/dev/null
pkill -f "$ROOT/node_modules/wrangler/wrangler-dist/cli.js dev" 2>/dev/null
pkill -f "$ROOT/node_modules/@cloudflare/workerd" 2>/dev/null
pkill -f "node dev/mock-mighty.mjs" 2>/dev/null
for i in $(seq 1 20); do
  (fuser 8787/tcp 54400/tcp >/dev/null 2>&1) || break
  sleep 0.5
done
true
