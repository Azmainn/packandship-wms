#!/bin/bash
# CI's proof that the free staging image works the way Render runs it (spec 0007,
# AC-14 to AC-23). Needs Docker and an empty Postgres database on localhost.
# Usage: deploy/free/ci-check.sh <image> <owner database url> [extra docker run arguments]
set -euo pipefail
image=$1
owner_url=$2
shift 2
web=http://localhost:10000
name=pns-free
# Checks read from a file or a variable, never `command | grep -q`: grep stops at the first
# match, and `pipefail` then turns the cut off command into a failure.
log=$(mktemp)
owner_password=$(sed -E 's#^[^:]+://[^:]+:([^@]+)@.*#\1#' <<<"$owner_url")

# Data keys for this run only (spec 0016 AC-2). By name, so no value is in a command line.
export DATA_ENCRYPTION_KEYS=${DATA_ENCRYPTION_KEYS:-ci:$(openssl rand -base64 32)}
export DATA_INDEX_KEY=${DATA_INDEX_KEY:-$(openssl rand -base64 32)}
data_keys=(-e DATA_ENCRYPTION_KEYS -e DATA_INDEX_KEY)

say() { echo "== $*"; }
fail() {
  echo "FAILED: $*" >&2
  docker logs "$name" 2>&1 | tail -60 | sed 's/#t=.*/#t=(hidden)/' >&2 || true
  exit 1
}
# The container's processes as "pid command", seen from outside. Not `docker exec`: its
# own process would hold every variable given with -e.
processes() { docker top "$name" -eo pid,args | tail -n +2; }
pid_of() { processes | awk -v name="$1" 'index($0, name) && !pid { pid = $1 } END { print pid }'; }
environ() { sudo cat "/proc/$1/environ" | tr '\0' '\n'; }
read_log() { docker logs "$name" >"$log" 2>&1; }
wait_healthy() {
  for _ in $(seq 1 180); do
    curl -fsS -m 10 --noproxy '*' "$web/healthz" >/dev/null 2>&1 && return
    [ "$(docker inspect -f '{{.State.Running}}' "$name")" = true ] || fail "the container stopped"
    sleep 1
  done
  fail "/healthz did not answer within 180 seconds"
}
links() { read_log; grep -c '/invite#t=' "$log" || true; }

say "image: not root, no .env, no source or tests of ours, no pg_dump"
if [ "$(docker run --rm "$@" "$image" id -u)" = 0 ]; then fail "runs as root"; fi
docker run --rm "$@" "$image" bash -c '
  ! command -v pg_dump && test ! -d src &&
  test -z "$(find /app -path "*/@pns/*/src" -prune -print -quit)" &&
  test -z "$(find /app -path "*/@pns/*" -name "*.test.*" -print -quit)" &&
  test -z "$(find /app -maxdepth 5 -name ".env*" -print -quit)"' || fail "unwanted files"

say "image: no build or test tools among the API's packages"
docker run --rm "$@" "$image" ls /app/api/node_modules/.pnpm >"$log"
grep -q '^better-auth@' "$log" || fail "can't read the API's packages"
if grep -E '^(next|vitest|esbuild|playwright|playwright-core|drizzle-kit)@' "$log"; then
  fail "build or test tools in the image"
fi

say "image: the app can write to the web app's cache only"
docker run --rm "$@" "$image" bash -c '
  cd /app/web/apps/web && test -w .next/cache && test ! -w server.js && test ! -w .next' ||
  fail "file permissions"

say "start with the free plan's limits and only what Render gives"
docker run -d --name "$name" --network host --memory=512m --memory-swap=512m --cpus=0.1 "$@" \
  -e NODE_ENV=production -e DEPLOY_ENV=staging -e LOG_LEVEL=info -e PORT=10000 \
  -e TRUST_PROXY=1 -e WORKER_IN_PROCESS=true -e DATABASE_POOL_MAX=8 -e MAIL_TRANSPORT=log \
  -e BETTER_AUTH_SECRET=ci-only-secret-0123456789abcdef0123456789 \
  -e DATABASE_APP_PASSWORD="${DATABASE_APP_PASSWORD:-pns-app-ci-only-password}" \
  -e DATABASE_RELAY_PASSWORD="${DATABASE_RELAY_PASSWORD:-pns-relay-ci-only-password}" \
  -e DATABASE_AUTH_PASSWORD="${DATABASE_AUTH_PASSWORD:-pns-auth-ci-only-password}" \
  -e DATABASE_MIGRATOR_URL="$owner_url" -e SENTRY_DSN= "${data_keys[@]}" \
  -e RENDER_EXTERNAL_URL="$web" -e RENDER_GIT_COMMIT=0123456789abcdef \
  -e FIRST_ADMIN_EMAIL=owner@example.com -e FIRST_ADMIN_NAME=Owner "$image" >/dev/null
started=$(date +%s)
wait_healthy
say "ready after $(($(date +%s) - started)) seconds"
# A tenth of a processor was for the start time. The rest is about memory and behaviour, and
# more load at once is the harder memory test; it also saves CI minutes (spec 0007, AC-22).
docker update --cpus=2 "$name" >/dev/null || say "one processor here, so the limit stays"

say "both apps answer, with the same version"
curl -fsS --noproxy '*' "$web/healthz" >"$log" || fail "/healthz"
grep -q '"commit":"0123456"' "$log" || fail "web version"
curl -fsS --noproxy '*' "$web/api/health" >"$log" || fail "/api/health"
grep -q '"status":"ok"' "$log" || fail "api health"
grep -q '"commit":"0123456"' "$log" || fail "api version"
curl -fsS --noproxy '*' -o /dev/null "$web/sign-in" || fail "the sign in page"
curl -fsS --noproxy '*' -o /dev/null "$web/design-system/sample-product.webp" || fail "public files"

say "the API answers inside the container only"
curl -fsS --noproxy '*' -o /dev/null http://127.0.0.1:4000/api/health || fail "the API inside"
outside=$(hostname -I | awk '{print $1}')
[ -n "$outside" ] || fail "this machine has no other address to test with"
if curl -sS --noproxy '*' -m 5 -o /dev/null "http://$outside:4000/api/health" 2>/dev/null; then
  fail "the API answers on $outside"
fi

say "no process holds the owner login; the web app holds no login and no data key"
api_pid=$(pid_of dist/main.js)
web_pid=$(pid_of next-server)
[ -n "$api_pid" ] && [ -n "$web_pid" ] || fail "can't find the two apps"
# First prove that this looks in the right place.
values=$(environ "$api_pid")
grep -q '^DATABASE_URL=.*pns_app' <<<"$values" || fail "can't read the API's environment"
for pid in $(processes | awk '{print $1}'); do
  values=$(environ "$pid") || continue # a short lived helper that has ended
  if grep -qE "^(DATABASE_MIGRATOR_URL|DATABASE_[A-Z]+_PASSWORD|FIRST_ADMIN_)|$owner_password@" <<<"$values"; then
    fail "process $pid holds a deploy only value"
  fi
done
values=$(environ "$web_pid")
if grep -qE '^(DATABASE_|DATA_|BETTER_AUTH_SECRET)' <<<"$values"; then
  fail "web holds a login or a data key"
fi

say "one invite link; none more after a restart on the same database"
[ "$(links)" = 1 ] || fail "expected one invite link, found $(links)"
curl -sS --noproxy '*' -o /dev/null "$web/sign-in"
docker restart -t 30 "$name" >/dev/null
wait_healthy
[ "$(links)" = 1 ] || fail "a second start printed another link"
grep -q '^first-admin: nothing to do' "$log" || fail "second start"

say "memory under load: 200 sign ins and 100 pages"
container_pid=$(docker inspect -f '{{.State.Pid}}' "$name")
group=/sys/fs/cgroup$(sudo cat "/proc/$container_pid/cgroup" | sed -n 's/^0:://p')
# "anon" is the memory the system can't take back; file cache, which it can, also counts
# towards Docker's own peak number.
most=$(mktemp)
(while sleep 1; do awk '/^anon /{print $2}' "$group/memory.stat" 2>/dev/null >>"$most"; done) &
sampler=$!
answers=$(mktemp)
# sign_ins <how many> <visitor's address> <forwarded address>, {} is the number: every one
# for another account. Cloudflare's header holds the visitor's address; what a visitor writes
# in X-Forwarded-For must not count (spec 0012). Whether Render sends the first one is
# checked on staging (docs/runbooks/isolation-check.md, step 17).
sign_ins() {
  seq "$1" | xargs -P 10 -I{} curl -s --noproxy '*' -m 60 -o /dev/null -w '%{http_code}\n' \
    -H "cf-connecting-ip: $2" -H "x-forwarded-for: $3" \
    -H "origin: $web" -H 'sec-fetch-site: same-origin' -H 'content-type: application/json' \
    -d '{"email":"nobody{}@example.com","password":"a wrong password {}"}' \
    "$web/api/auth/sign-in/email" >"$answers" || true
}
# Each from its own address, so no sign in limit stops one before the password work.
sign_ins 200 '198.51.100.{}' 10.0.0.1
[ "$(grep -c '^401$' "$answers")" = 200 ] || fail "sign ins: $(sort "$answers" | uniq -c | xargs)"
seq 100 | xargs -P 10 -I{} curl -s --noproxy '*' -m 60 -o /dev/null -w '%{http_code}\n' \
  "$web/sign-in" >"$answers" || true
[ "$(grep -c '^200$' "$answers")" = 100 ] || fail "pages: $(sort "$answers" | uniq -c | xargs)"
kill "$sampler" 2>/dev/null || true # gone already where there is no cgroup v2
[ "$(docker inspect -f '{{.State.OOMKilled}}' "$name")" = false ] || fail "killed for memory"
if [ -f "$group/memory.events" ]; then
  [ -s "$most" ] || fail "no memory reading"
  used=$(($(sort -n "$most" | tail -1) / 1048576))
  say "at most ${used} MB in use, of 512"
  [ "$used" -le 400 ] || fail "too close to the free plan's limit"
  grep -q '^oom_kill 0$' "$group/memory.events" || fail "a process was killed for memory"
elif [ -n "${CI:-}" ]; then
  fail "no memory numbers for the container"
else
  say "SKIPPED the memory numbers: this machine has no cgroup v2"
fi

say "the sign in limit is on: 30 from one visitor, whatever X-Forwarded-For claims"
sign_ins 40 203.0.113.7 '198.51.100.{}'
[ "$(grep -c '^401$' "$answers")" = 30 ] && [ "$(grep -c '^429$' "$answers")" = 10 ] ||
  fail "one address: $(sort "$answers" | uniq -c | xargs)"

say "no password and no data key in the log"
read_log
if grep -qF -e "$owner_password" -e ci-only-secret -e ci-only-password \
  -e "${DATA_ENCRYPTION_KEYS#*:}" -e "$DATA_INDEX_KEY" "$log"; then
  fail "a password or a data key is in the log"
fi

say "no visitor's address in the log, and a line when it was missing"
sign_ins 1 '' 192.0.2.99
[ "$(cat "$answers")" = 401 ] || fail "without Cloudflare's header: $(cat "$answers")"
read_log
if grep -qF -e 198.51.100. -e 203.0.113.7 -e 192.0.2.99 -e 10.0.0.1 "$log"; then
  fail "an address is in the log"
fi
grep -qF '"auth.client_address_fallback","reason":"missing"' "$log" ||
  fail "no line for a sign in without Cloudflare's header"

say "a stop request ends the container cleanly"
docker stop -t 30 "$name" >/dev/null
code=$(docker inspect -f '{{.State.ExitCode}}' "$name")
[ "$code" = 0 ] || fail "exit code $code after a stop request"

say "when one app dies the container ends, with an error"
docker start "$name" >/dev/null
wait_healthy
sudo kill -KILL "$(pid_of dist/main.js)"
code=$(timeout 40 docker wait "$name") || fail "still running after the API died"
[ "$code" = 1 ] || fail "exit code $code after the API died"
docker rm -f "$name" >/dev/null

# failed_start <how the last line begins> [docker run arguments]: a start that can't succeed.
# The database login is wrong too, so an error about anything else came before the database.
failed_start() {
  local expected=$1 code=0 last
  shift
  timeout 60 docker run --name "$name" --network host "$@" \
    -e NODE_ENV=production -e DEPLOY_ENV=staging -e PORT=10000 -e WEB_ORIGIN="$web" \
    -e DATABASE_APP_PASSWORD=ci-only-password-app -e DATABASE_RELAY_PASSWORD=ci-only-password-relay \
    -e DATABASE_AUTH_PASSWORD=ci-only-password-auth -e TRUST_PROXY=1 \
    -e BETTER_AUTH_SECRET=ci-only-secret-0123456789abcdef0123456789 \
    -e DATABASE_MIGRATOR_URL=postgresql://nobody:wrong@localhost:5432/none "$image" \
    >"$log" 2>&1 || code=$?
  [ "$code" = 1 ] || fail "exit code $code after a failed start step"
  # The start step's own message must be the last line: nothing ran after it.
  last=$(tail -n 1 "$log")
  [[ $last == "$expected"* ]] || fail "it ended with: $last"
  if curl -sS -m 5 --noproxy '*' -o /dev/null "$web/healthz" 2>/dev/null; then fail "web is up"; fi
  docker rm -f "$name" >/dev/null
}

say "a start step that fails ends the container before any port opens"
failed_start 'free start failed: password authentication failed' "$@" "${data_keys[@]}"

say "a missing or wrong data key stops the start before any migration, and is not in the log"
failed_start '  - DATA_INDEX_KEY: missing' "$@" -e DATA_ENCRYPTION_KEYS
if grep -q '^predeploy:' "$log"; then fail "the pre deploy step ran without a data key"; fi
failed_start '  - DATA_INDEX_KEY: must be 32 bytes' "$@" -e DATA_ENCRYPTION_KEYS \
  -e DATA_INDEX_KEY="ci-only-wrong-key"
if grep -qE '^predeploy:|ci-only-wrong-key' "$log"; then
  fail "the pre deploy step ran with a wrong data key, or the key is in the log"
fi
say "all good"
