#!/bin/bash
# Runs the two apps of free staging in one container (spec 0007 amendment).
#
#   browser -> web app (public port $PORT) -> API (127.0.0.1:4000, not reachable from outside)
#
# free-start.js has already run the migrations and then turned into this script, so the
# database owner's login is gone from the environment. Temporary: deleted when staging
# moves to the paid setup.
set -u

# Heap caps in MB, so Node cleans up in time: the container has only 512 MB for everything.
# Measured 22 Dec 2026 under load (400 sign ins, 300 pages), after a clean up: the API
# used 55 MB and the web app 32 MB of heap. How to measure: spec 0007, "Heap caps".
API_HEAP_MB=128
WEB_HEAP_MB=96

api="" # process id of the API
web="" # process id of the web app

# Ask both apps to stop.
stop_apps() {
  for pid in $api $web; do kill -TERM "$pid" 2>/dev/null; done
}

# Render wants to stop the container (a new version, or a restart): stop cleanly.
on_term() {
  trap '' TERM INT
  stop_apps
  wait
  exit 0
}
trap on_term TERM INT

# Something broke. Stop whatever still runs, give it 15 seconds, then force it. Leaving
# with an error makes Render start a fresh container.
fail() {
  trap '' TERM INT
  echo "start.sh: $1" >&2
  stop_apps
  (sleep 15; for pid in $api $web; do kill -KILL "$pid" 2>/dev/null; done) &
  wait $api $web
  exit 1
}

# 1. The API, on an address only this container can reach.
cd /app/api || fail "no /app/api"
LISTEN_HOST=127.0.0.1 PORT=4000 \
  node --max-old-space-size="$API_HEAP_MB" dist/deploy/launch.js &
api=$!

# 2. Wait until it answers. The public port opens after that, so Render never sends
#    visitors to a version whose API is not up.
waited=0
until (exec 3<>/dev/tcp/127.0.0.1/4000) 2>/dev/null; do
  kill -0 "$api" 2>/dev/null || fail "the API stopped while starting"
  waited=$((waited + 1))
  [ "$waited" -le 150 ] || fail "the API did not open its port in time"
  sleep 1 &
  wait $! # unlike a plain sleep, this can be interrupted by a stop request
done

# 3. The web app. `env -i` gives it only these values, so its own environment holds no
#    database login. It runs as the same user as the API, though: code that broke into it
#    could still read the API's logins from /proc. Accepted for free staging (spec 0007).
cd /app/web || fail "no /app/web"
env -i PATH="$PATH" NODE_ENV=production DEPLOY_ENV="$DEPLOY_ENV" \
  PORT="${PORT:-10000}" HOSTNAME=0.0.0.0 \
  RENDER_GIT_COMMIT="${RENDER_GIT_COMMIT:-}" \
  API_INTERNAL_URL=http://127.0.0.1:4000 \
  NEXT_TELEMETRY_DISABLED=1 NODE_OPTIONS="--max-old-space-size=$WEB_HEAP_MB" \
  node apps/web/server.js &
web=$!

# 4. Both should run for ever. If either ends, end the container.
wait -n "$api" "$web"
fail "one of the two apps stopped (exit code $?)"
