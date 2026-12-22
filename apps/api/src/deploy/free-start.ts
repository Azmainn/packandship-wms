import { spawn } from "node:child_process";
import path from "node:path";
import { MigratorDatabase, recordAudit, schema as s, SEED_DEFAULTS, withDeployLock } from "@pns/db";
import { parseEnv } from "@pns/shared";
import { and, eq, gt, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import { predeployEnvSchema, runPredeploy, type PredeployEnv } from "./predeploy";
import { runtimeDatabaseEnv } from "./runtime-env";

/**
 * The first program in the free staging container (spec 0007 amendment). Render's free
 * plan has no pre deploy step and no shell, so this does both jobs on every start:
 * migrations and seed, then the first admin's invite. Then it turns into `start.sh`,
 * which runs the apps without the database owner's login.
 *
 * Temporary: deleted when staging moves to the paid setup.
 */

type Env = Record<string, string | undefined>;
type Log = (line: string) => void;

export const freeStartEnvSchema = predeployEnvSchema.superRefine((env, ctx) => {
  if (env.DEPLOY_ENV !== "staging") {
    ctx.addIssue({ code: "custom", path: ["DEPLOY_ENV"], message: "must be staging" });
  }
  if (env.BACKUP_BEFORE_MIGRATE) {
    // The free image has no pg_dump.
    ctx.addIssue({ code: "custom", path: ["BACKUP_BEFORE_MIGRATE"], message: "must be off" });
  }
});

/** The public address: typed by hand, else the one Render gives every web service (AC-20). */
export function webOrigin(env: Env): string {
  const { WEB_ORIGIN } = parseEnv(z.object({ WEB_ORIGIN: z.url() }), {
    WEB_ORIGIN: env.WEB_ORIGIN || env.RENDER_EXTERNAL_URL,
  });
  return WEB_ORIGIN;
}

/** What the running apps get: no owner login, no role passwords, no first admin (AC-16). */
export function handOverEnv(env: Env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(runtimeDatabaseEnv(env))) {
    if (value !== undefined && !key.startsWith("FIRST_ADMIN_")) out[key] = value;
  }
  return out;
}

export interface FirstAdmin {
  email: string;
  name: string;
}

/** The two typed values, or null (with the reason in the log, never the value). */
export function readFirstAdmin(env: Env, log: Log): FirstAdmin | null {
  const email = env.FIRST_ADMIN_EMAIL?.trim() ?? "";
  const name = env.FIRST_ADMIN_NAME?.trim() ?? "";
  if (!email && !name) return null;
  if (!z.email().safeParse(email).success) {
    log("first-admin: skipped, FIRST_ADMIN_EMAIL is empty or not an email address");
    return null;
  }
  if (name.length < 1 || name.length > 120) {
    log("first-admin: skipped, FIRST_ADMIN_NAME must have 1 to 120 characters");
    return null;
  }
  return { email: email.toLowerCase(), name };
}

/**
 * True when the first admin still needs a link: no active admin, and no open invite for
 * this email. An open invite to another address (a typing mistake, corrected since) is
 * revoked, or its link would stay a way in for days (AC-21).
 */
export async function firstAdminNeedsInvite(migratorUrl: string, email: string): Promise<boolean> {
  const owner = new MigratorDatabase({
    connectionString: migratorUrl,
    poolMax: 1,
    applicationName: "pns-first-admin",
  });
  try {
    return await owner.transaction(async (tx) => {
      const [org] = await tx
        .select({ id: s.organizations.id })
        .from(s.organizations)
        .where(eq(s.organizations.slug, SEED_DEFAULTS.orgSlug));
      if (!org) throw new Error("the seed organization is missing");
      const [active] = await tx
        .select({ id: s.users.id })
        .from(s.users)
        .where(
          and(eq(s.users.orgId, org.id), eq(s.users.role, "admin"), eq(s.users.status, "active")),
        )
        .limit(1);
      if (active) return false;

      const openAdminInvite = and(
        eq(s.invites.orgId, org.id),
        eq(s.invites.kind, "invite"),
        eq(s.users.role, "admin"),
        isNull(s.invites.acceptedAt),
        isNull(s.invites.revokedAt),
      );
      const stale = await tx
        .select({ id: s.invites.id })
        .from(s.invites)
        .innerJoin(s.users, eq(s.users.id, s.invites.userId))
        // `invited_by` is null only for an invite made from a terminal, as this one is.
        .where(and(openAdminInvite, isNull(s.invites.invitedBy), ne(s.users.email, email)));
      for (const { id } of stale) {
        // Again only while it is open: someone may have accepted it a moment ago.
        const [revoked] = await tx
          .update(s.invites)
          .set({ revokedAt: new Date() })
          .where(
            and(eq(s.invites.id, id), isNull(s.invites.acceptedAt), isNull(s.invites.revokedAt)),
          )
          .returning({ id: s.invites.id });
        if (revoked)
          await recordAudit(tx, { action: "invite.revoked", orgId: org.id, targetId: id });
      }
      const open = await tx
        .select({ id: s.invites.id })
        .from(s.invites)
        .innerJoin(s.users, eq(s.users.id, s.invites.userId))
        .where(and(openAdminInvite, eq(s.users.email, email), gt(s.invites.expiresAt, new Date())));
      return open.length === 0;
    });
  } finally {
    await owner.close();
  }
}

/** The existing command, which prints the link to the log. Resolves to its exit code. */
function runInviteCommand(admin: FirstAdmin): Promise<number> {
  const cli = path.resolve(__dirname, "../scripts/auth-cli.js");
  const args = [cli, "invite-admin", "--email", admin.email, "--name", admin.name];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { stdio: "inherit" });
    child.once("error", reject);
    child.once("close", (code) => resolve(code ?? 1));
  });
}

/** Issues the first admin's invite when one is needed. Never stops the start (AC-21). */
export async function firstAdminStep(
  env: Env & Pick<PredeployEnv, "DATABASE_MIGRATOR_URL">,
  log: Log,
  invite: (admin: FirstAdmin) => Promise<number> = runInviteCommand,
): Promise<void> {
  const admin = readFirstAdmin(env, log);
  if (!admin) return;
  const url = env.DATABASE_MIGRATOR_URL;
  try {
    // Locked, so two starts at once still give one link.
    await withDeployLock(url, async () => {
      if (!(await firstAdminNeedsInvite(url, admin.email))) {
        log("first-admin: nothing to do");
        return;
      }
      log("first-admin: invite link follows");
      const code = await invite(admin);
      if (code !== 0) log(`first-admin: failed, the invite command exited ${code}`);
    });
  } catch (error) {
    log(`first-admin: failed, ${error instanceof Error ? error.message : "unknown error"}`);
  }
}

/** Entry point: `node dist/deploy/free-start.js`, the container's start command. */
async function main(): Promise<void> {
  const log: Log = (line) => console.error(line);
  const env = parseEnv(freeStartEnvSchema);
  // Set for the invite command below and for the apps.
  process.env.WEB_ORIGIN = webOrigin(process.env);
  await runPredeploy(env);
  await firstAdminStep({ ...process.env, DATABASE_MIGRATOR_URL: env.DATABASE_MIGRATOR_URL }, log);

  // Become start.sh: same process, new program and new environment. Nothing of the owner
  // login is left in this container, not even in /proc (AC-16).
  const script = "/app/start.sh";
  process.execve!(script, [script], handOverEnv(process.env));
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error("free start failed:", error instanceof Error ? error.message : "unknown");
    process.exit(1);
  });
}
