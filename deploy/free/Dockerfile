# syntax=docker/dockerfile:1.29.0@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
# Dependabot does not read the line above: move its version and digest by hand.
# Free staging (spec 0007 amendment): the web app and the API in one image, because
# Render's free plan has no private service. Temporary: deleted when staging moves to
# the paid setup, which uses apps/api/Dockerfile and apps/web/Dockerfile.

FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS build
# Next bakes the /api rewrite in at build time: the API lives in the same container.
ENV CI=1 HUSKY=0 TURBO_TELEMETRY_DISABLED=1 NEXT_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 \
  NODE_ENV=production DEPLOY_ENV=staging API_INTERNAL_URL=http://127.0.0.1:4000
RUN corepack enable
WORKDIR /repo
COPY . .
RUN NODE_ENV=development pnpm install --frozen-lockfile
RUN pnpm turbo run build --filter=@pns/api... --filter=@pns/web... --output-logs=errors-only
# The first three paths and the find are the same as in apps/api/Dockerfile; the last
# path is our own packages' source, which `pnpm deploy` copies along.
RUN pnpm --filter @pns/api deploy --prod /out \
  && rm -rf /out/.env* /out/src /out/vitest.config.mts /out/tsconfig*.json /out/Dockerfile \
  && find /out -path '*/@pns/*/src' -type d -prune -exec rm -rf {} + \
  && find /out -type f \( -name '*.test.js' -o -name '*.test.js.map' -o -name '*.test.d.ts' \) -delete

FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY --from=build /out ./api
# Next's standalone server, with its static files and public folder beside it. The user
# below can write to its cache and nothing else.
COPY --from=build /repo/apps/web/.next/standalone ./web
COPY --from=build /repo/apps/web/.next/static ./web/apps/web/.next/static
COPY --from=build /repo/apps/web/public ./web/apps/web/public
RUN install -d -o node -g node ./web/apps/web/.next/cache
COPY --chmod=755 deploy/free/start.sh ./start.sh
USER node
WORKDIR /app/api
EXPOSE 10000
# Migrations, seed and the first admin; then it turns into /app/start.sh.
CMD ["node", "dist/deploy/free-start.js"]
