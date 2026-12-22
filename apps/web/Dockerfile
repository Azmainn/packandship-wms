# syntax=docker/dockerfile:1.29.0@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
# Dependabot does not read the line above: move its version and digest by hand.
# Web image (spec 0007). Built by Render from the repo root and in CI on every PR.
# Next bakes the /api rewrite at build time, so the API's private address is a
# build argument (Render passes service env vars as build args). Not a secret.

FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS build
ARG API_INTERNAL_URL
ARG API_INTERNAL_HOSTPORT
# No default: a build that is not told where it runs must fail, not pass as staging.
ARG DEPLOY_ENV
ENV CI=1 HUSKY=0 TURBO_TELEMETRY_DISABLED=1 NEXT_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 \
  NODE_ENV=production DEPLOY_ENV=$DEPLOY_ENV \
  API_INTERNAL_URL=$API_INTERNAL_URL API_INTERNAL_HOSTPORT=$API_INTERNAL_HOSTPORT
RUN corepack enable
WORKDIR /repo
COPY . .
RUN NODE_ENV=development pnpm install --frozen-lockfile
RUN pnpm turbo run build --filter=@pns/web... --output-logs=errors-only

FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0
WORKDIR /app
# Next's standalone server: only the files the app traced, workspace packages included.
# The user below can write to its cache and nothing else.
COPY --from=build /repo/apps/web/.next/standalone ./
COPY --from=build /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build /repo/apps/web/public ./apps/web/public
RUN install -d -o node -g node ./apps/web/.next/cache
USER node
EXPOSE 10000
CMD ["node", "apps/web/server.js"]
