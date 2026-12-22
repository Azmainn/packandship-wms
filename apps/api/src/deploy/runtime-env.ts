import { APP_ROLE, AUTH_ROLE, RELAY_ROLE, urlForRole } from "@pns/db";

type Env = Record<string, string | undefined>;

/** Variables only the pre deploy step may hold (spec 0007, AC-5). */
export const DEPLOY_ONLY_VARS = [
  "DATABASE_MIGRATOR_URL",
  "DATABASE_APP_PASSWORD",
  "DATABASE_RELAY_PASSWORD",
  "DATABASE_AUTH_PASSWORD",
  "BACKUP_BEFORE_MIGRATE",
  "BACKUP_PUBLIC_KEY",
  "BACKUP_S3_ENDPOINT",
  "BACKUP_S3_REGION",
  "BACKUP_S3_BUCKET",
  "BACKUP_S3_ACCESS_KEY_ID",
  "BACKUP_S3_SECRET_ACCESS_KEY",
] as const;

/**
 * The API's runtime database env, derived on a deployed service where Render hands
 * us only the migrator's connection string and the generated role passwords
 * (spec 0007, AC-5): `DATABASE_URL` as `pns_app`, `DATABASE_RELAY_URL` as
 * `pns_relay`, `DATABASE_AUTH_URL` as `pns_auth` (ADR 0005), same host and
 * database. URLs set explicitly win. The migrator URL
 * and the passwords are dropped, so the app process never holds the privileged
 * login. Pure: returns a new object.
 */
export function runtimeDatabaseEnv(env: Env, options: { keepDeployVars?: boolean } = {}): Env {
  const out: Env = { ...env };
  const migrator = env.DATABASE_MIGRATOR_URL;
  if (migrator) {
    if (!out.DATABASE_URL && env.DATABASE_APP_PASSWORD) {
      out.DATABASE_URL = urlForRole(migrator, APP_ROLE, env.DATABASE_APP_PASSWORD);
    }
    if (!out.DATABASE_RELAY_URL && env.DATABASE_RELAY_PASSWORD) {
      out.DATABASE_RELAY_URL = urlForRole(migrator, RELAY_ROLE, env.DATABASE_RELAY_PASSWORD);
    }
    if (!out.DATABASE_AUTH_URL && env.DATABASE_AUTH_PASSWORD) {
      out.DATABASE_AUTH_URL = urlForRole(migrator, AUTH_ROLE, env.DATABASE_AUTH_PASSWORD);
    }
  }
  // Owner tools run from a Render shell (auth CLI) keep the migrator; the app never does.
  if (!options.keepDeployVars) for (const name of DEPLOY_ONLY_VARS) delete out[name];
  return out;
}

/** What a running app gets: no owner login, no role passwords, no first admin (AC-5, AC-16). */
export function handOverEnv(env: Env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(runtimeDatabaseEnv(env))) {
    if (value !== undefined && !key.startsWith("FIRST_ADMIN_")) out[key] = value;
  }
  return out;
}

/** Replace `process.env`'s contents in place with `next` (keys missing from `next` go). */
export function replaceProcessEnv(next: Env, target: NodeJS.ProcessEnv = process.env): void {
  for (const key of Object.keys(target)) if (!(key in next)) delete target[key];
  for (const [key, value] of Object.entries(next)) {
    if (value === undefined) delete target[key];
    else target[key] = value;
  }
}

/**
 * A deployed API that was started without the launcher would hold the owner login
 * (AC-5), so it refuses to start. Names variables only.
 */
export function assertNoDeployVars(env: Env): void {
  if ((env.DEPLOY_ENV ?? "development") === "development") return;
  const held = DEPLOY_ONLY_VARS.filter((name) => env[name]);
  if (held.length > 0)
    throw new Error(
      `Start the API with dist/deploy/launch.js: it must not hold ${held.join(", ")}`,
    );
}
