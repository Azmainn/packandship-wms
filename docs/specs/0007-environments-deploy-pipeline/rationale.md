# 0007 rationale

## How code reaches Render

| Option | Moving parts | Migrations | Verdict |
|---|---|---|---|
| 1. Render Blueprint, Render builds the Dockerfiles, `autoDeployTrigger: checksPass`, `preDeployCommand` | Render and GitHub checks | Inside Render's private network, before the new version starts; a failure keeps the old version | **Chosen** |
| 2. GitHub Actions builds and pushes images to GHCR, then calls a Render deploy hook | Registry, a registry credential in Render, a deploy hook secret in GitHub | Still needs the pre deploy step (the database is private) | More to run for no gain at two services |
| 3. Render native Node runtime (no Docker) | Fewest | Same as 1 | Spec 0001 fixes Docker images, and Docker keeps a move off Render possible |

## When migrations run

- Pre deploy command (chosen): runs once per deploy, before traffic moves; Render keeps the old version on failure. Needs a paid instance, which Stage 0 already has.
- On API boot: two instances race, a failure means the new instance crash loops.
- From GitHub Actions: the database would need a public address.

Because the old version keeps serving while the new one migrates and starts, every migration must work with the version before it (expand, then contract in a later release). This is already the forward only rule (CLAUDE.md rule 13).

### Free staging (22 Dec 2026)

The free plan has no pre deploy command, so on free staging the same steps run when the container starts. The two objections above are answered there, not waved away: an advisory lock removes the race, and a failed start never opens a port, so Render keeps the old version serving. The paid setup keeps its pre deploy command. Options and reasons: [0007-free-staging.md](0007-free-staging.md).

## Backups

Render's point in time recovery is continuous and covers most mistakes. CLAUDE.md rule 13 asks for a fresh backup before every production migration; a dump taken in the same step, encrypted to a key only the owner holds and stored outside Render, is the strongest form of that and costs nothing at pilot size on R2. Encryption uses Node's own crypto (RSA-OAEP wrapping an AES-256-GCM key), so the image needs only `pg_dump`, no extra binaries.

## Logs and errors

pino through `nestjs-pino` and `@sentry/nestjs` are fixed by spec 0001. Render keeps service logs for a limited window on the Hobby workspace; a log drain is a later choice (feature 60).
