#!/bin/bash
# Proves that .dockerignore keeps every .env file out of an image build, however deep it
# sits. Builds from made up files: a git checkout has no .env, so the real build can't show it.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
mkdir -p "$work/context/apps/api" "$work/context/packages/db" "$work/out"
cd "$work/context"
cp "$root/.dockerignore" .
touch .env .env.local .env.example apps/api/.env apps/api/.env.local packages/db/.env.production apps/api/kept
printf 'FROM scratch\nCOPY . /\n' | docker build --quiet --file - --output "type=local,dest=$work/out" .
[ -f "$work/out/apps/api/kept" ] || { echo "FAILED: nothing was copied" >&2; exit 1; }
found=$(cd "$work/out" && find . -name '.env*' ! -path ./.env.example)
[ -z "$found" ] || { echo "FAILED: reached the image build:" $found >&2; exit 1; }
echo ".dockerignore keeps every .env out"
