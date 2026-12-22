import "reflect-metadata";
// First: a Render shell has only the migrator URL; derive DATABASE_URL before AppModule loads.
import "../deploy/tool-env";
import { parseArgs } from "node:util";
import { NestFactory } from "@nestjs/core";
import {
  MigratorDatabase,
  SEED_DEFAULTS,
  schema as s,
  withBootstrapScope,
  type Database,
} from "@pns/db";
import { parseEnv, pgUrlSchema } from "@pns/shared";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { AppModule } from "../app.module";
import { DATABASE } from "../infra.module";
import { InviteService } from "../invites/invite.service";

/**
 * Terminal commands (spec 0004), for when nobody can sign in yet:
 * - `invite-admin --email --name`: the org's first admin (AC-15). Run again to reissue
 *   the link; refused once the org has an active admin.
 * - `recover --email`: two factor reset for a user who lost their phone (AC-13).
 * The link is printed once to stdout and never logged. The org is `SEED_ORG_SLUG`.
 */
async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { values } = parseArgs({
    args: rest,
    options: { email: { type: "string" }, name: { type: "string" } },
  });
  const env = parseEnv(
    z.object({
      DATABASE_MIGRATOR_URL: pgUrlSchema,
      SEED_ORG_SLUG: z.string().default(SEED_DEFAULTS.orgSlug),
    }),
  );
  const email = z.email().parse(values.email);

  // The migrator only turns the org slug into an id (organizations is RLS scoped).
  const owner = new MigratorDatabase({
    connectionString: env.DATABASE_MIGRATOR_URL,
    poolMax: 1,
    applicationName: "pns-auth-cli",
  });
  const orgId = await owner
    .transaction(async (tx) => {
      const [org] = await tx
        .select({ id: s.organizations.id })
        .from(s.organizations)
        .where(eq(s.organizations.slug, env.SEED_ORG_SLUG));
      return org?.id;
    })
    .finally(() => owner.close());
  if (!orgId) throw new Error(`No organization with slug ${env.SEED_ORG_SLUG}. Run db:seed first.`);

  process.env.WORKER_IN_PROCESS = "false";
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ["error"] });
  try {
    const invites = app.get(InviteService);
    let link: string | null;
    if (command === "invite-admin") {
      const name = z.string().min(1).max(120).parse(values.name);
      link = await invites.issueFirstAdmin(orgId, email, name);
    } else if (command === "recover") {
      const db = app.get<Database>(DATABASE);
      const userId = await withBootstrapScope(db, orgId, async (tx) => {
        const [u] = await tx
          .select({ id: s.users.id })
          .from(s.users)
          .where(eq(s.users.email, email.toLowerCase()));
        return u?.id;
      });
      if (!userId) throw new Error("No user with this email in the organization");
      link = await invites.resetTwoFactor(
        { userId: null, scope: { orgId, clientIds: "all", userId: null } },
        userId,
      );
    } else {
      throw new Error("Usage: auth-cli invite-admin --email --name | recover --email");
    }
    process.stdout.write(`${link}\n`);
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "auth command failed");
  process.exit(1);
});
