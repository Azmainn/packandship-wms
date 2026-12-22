# syntax=docker/dockerfile:1.29.0@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
# Dependabot does not read the line above: move its version and digest by hand.
# API image (spec 0007). Built by Render from the repo root and in CI on every PR.
# Start command: the launcher (derives the app logins, then becomes the API without the
# migrator login).
# Pre deploy command (render.yaml): node dist/deploy/predeploy.js

FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS build
ENV CI=1 HUSKY=0 TURBO_TELEMETRY_DISABLED=1 NEXT_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm turbo run build --filter=@pns/api... --output-logs=errors-only
# Production dependencies only, workspace packages copied in (no symlinks to /repo).
RUN pnpm --filter @pns/api deploy --prod /out \
  && rm -rf /out/.env* /out/src /out/vitest.config.mts /out/tsconfig*.json /out/Dockerfile \
  && find /out -type f \( -name '*.test.js' -o -name '*.test.js.map' -o -name '*.test.d.ts' \) -delete

FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS runtime
# pg_dump 16 for the pre deploy backup (must match the server's major version),
# from the PostgreSQL project's own apt repository. Its signing key is in this repo, so a
# build never trusts a key it just downloaded (fingerprint: docs/runbooks/deploy.md).
COPY deploy/apt.postgresql.org.asc /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" \
    > /etc/apt/sources.list.d/pgdg.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends postgresql-client-16 \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=root:root /out .
USER node
EXPOSE 10000
CMD ["node", "dist/deploy/launch.js"]
