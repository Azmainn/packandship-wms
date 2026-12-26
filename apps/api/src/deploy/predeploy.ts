import { runMigrations, runSeed, setupRoles, withDeployLock, type RolePasswords } from "@pns/db";
import {
  baseEnvSchema,
  dataProtectionEnvSchema,
  deployEnvSchema,
  envFlag,
  parseEnv,
  releaseOf,
  pgUrlSchema,
  rolePasswordSchema,
} from "@pns/shared";
import { setupQueues } from "@pns/worker";
import { z } from "zod";
import { checkDataKeys } from "../config/env";
import { parsePublicKey } from "./backup-crypto";
import { runBackup, type BackupResult } from "./backup";
import { S3ObjectStore, type ObjectStore } from "./object-store";

export const predeployEnvSchema = baseEnvSchema
  .extend(deployEnvSchema.shape)
  // Not used here: a wrong key must stop the deploy before the backup and any migration
  // (spec 0016 AC-2), while the version before it still serves.
  .extend(dataProtectionEnvSchema.shape)
  .extend({
    DATABASE_MIGRATOR_URL: pgUrlSchema,
    DATABASE_APP_PASSWORD: rolePasswordSchema,
    DATABASE_RELAY_PASSWORD: rolePasswordSchema,
    DATABASE_AUTH_PASSWORD: rolePasswordSchema,
    /** Always on in production (refused off); a switch elsewhere. */
    BACKUP_BEFORE_MIGRATE: envFlag.default(false),
    BACKUP_PUBLIC_KEY: z.string().min(1).optional(),
    BACKUP_S3_ENDPOINT: z.url({ protocol: /^https?$/ }).optional(),
    BACKUP_S3_REGION: z.string().min(1).default("auto"),
    BACKUP_S3_BUCKET: z.string().min(3).optional(),
    BACKUP_S3_ACCESS_KEY_ID: z.string().min(1).optional(),
    BACKUP_S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  })
  .superRefine((env, ctx) => {
    checkDataKeys(env, ctx);
    if (env.DEPLOY_ENV === "production" && !env.BACKUP_BEFORE_MIGRATE) {
      // CLAUDE.md rule 13: never migrate production without a fresh backup.
      ctx.addIssue({
        code: "custom",
        path: ["BACKUP_BEFORE_MIGRATE"],
        message: "must be true in production",
      });
    }
    if (env.BACKUP_BEFORE_MIGRATE || env.DEPLOY_ENV === "production") {
      for (const name of [
        "BACKUP_PUBLIC_KEY",
        "BACKUP_S3_ENDPOINT",
        "BACKUP_S3_BUCKET",
        "BACKUP_S3_ACCESS_KEY_ID",
        "BACKUP_S3_SECRET_ACCESS_KEY",
      ] as const) {
        if (!env[name]) ctx.addIssue({ code: "custom", path: [name], message: "missing" });
      }
    }
  });
export type PredeployEnv = z.infer<typeof predeployEnvSchema>;

export interface PredeploySteps {
  /** Runs every other step while holding the deploy lock (AC-17). */
  lock(url: string, fn: () => Promise<void>): Promise<void>;
  backup(env: PredeployEnv): Promise<BackupResult>;
  migrate(url: string): Promise<void>;
  queues(url: string): Promise<void>;
  roles(url: string, passwords: RolePasswords): Promise<void>;
  seed(url: string): Promise<unknown>;
}

function backupStore(env: PredeployEnv): ObjectStore {
  return new S3ObjectStore({
    endpoint: env.BACKUP_S3_ENDPOINT ?? "",
    region: env.BACKUP_S3_REGION,
    bucket: env.BACKUP_S3_BUCKET ?? "",
    accessKeyId: env.BACKUP_S3_ACCESS_KEY_ID ?? "",
    secretAccessKey: env.BACKUP_S3_SECRET_ACCESS_KEY ?? "",
  });
}

export const defaultSteps: PredeploySteps = {
  lock: (url, fn) => withDeployLock(url, fn),
  backup: (env) =>
    runBackup({
      migratorUrl: env.DATABASE_MIGRATOR_URL,
      publicKey: parsePublicKey(env.BACKUP_PUBLIC_KEY ?? ""),
      store: backupStore(env),
      deployEnv: env.DEPLOY_ENV,
      commit: releaseOf(env).commit,
    }),
  migrate: runMigrations,
  queues: setupQueues,
  roles: setupRoles,
  seed: (url) => runSeed(url),
};

/**
 * Render's pre deploy command (spec 0007, AC-4): runs before the new version
 * starts, on its own instance. Backup (when on), migrations, queue setup, login
 * setup, seed, in that order; the first failure throws, the process exits non zero
 * and Render keeps the old version. Every step is safe to run again, and two runs at
 * once take turns (AC-17).
 */
export async function runPredeploy(
  env: PredeployEnv,
  steps: PredeploySteps = defaultSteps,
  log: (line: string) => void = (l) => console.error(l),
): Promise<void> {
  const { deployEnv, commit } = releaseOf(env);
  log(`predeploy: ${deployEnv} ${commit ?? "(no commit)"}`);
  await steps.lock(env.DATABASE_MIGRATOR_URL, () => runSteps(env, steps, log));
}

async function runSteps(
  env: PredeployEnv,
  steps: PredeploySteps,
  log: (line: string) => void,
): Promise<void> {
  if (env.BACKUP_BEFORE_MIGRATE) {
    const backup = await steps.backup(env);
    log(`predeploy: backup ${backup.key} ${backup.size} bytes sha256=${backup.sha256}`);
  } else {
    log("predeploy: backup off (BACKUP_BEFORE_MIGRATE=false)");
  }
  await steps.migrate(env.DATABASE_MIGRATOR_URL);
  log("predeploy: migrations applied");
  await steps.queues(env.DATABASE_MIGRATOR_URL);
  log("predeploy: queues up to date");
  await steps.roles(env.DATABASE_MIGRATOR_URL, {
    appPassword: env.DATABASE_APP_PASSWORD,
    relayPassword: env.DATABASE_RELAY_PASSWORD,
    authPassword: env.DATABASE_AUTH_PASSWORD,
  });
  log("predeploy: pns_app, pns_relay and pns_auth can log in");
  await steps.seed(env.DATABASE_MIGRATOR_URL);
  log("predeploy: seed done");
}

/** Entry point for `node dist/deploy/predeploy.js`. */
function main(): void {
  let env: PredeployEnv;
  try {
    env = parseEnv(predeployEnvSchema);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "predeploy: bad environment");
    process.exit(1);
  }
  runPredeploy(env).then(
    () => process.exit(0),
    (error: unknown) => {
      // Messages from pg, pg_dump and the S3 client name the problem, not secrets.
      console.error("predeploy failed:", error instanceof Error ? error.message : "unknown");
      process.exit(1);
    },
  );
}

if (require.main === module) main();
