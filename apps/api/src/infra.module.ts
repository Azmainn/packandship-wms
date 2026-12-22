import { Global, Inject, Logger, Module, type OnApplicationShutdown } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { APP_ROLE, AUTH_ROLE, Database } from "@pns/db";
import { startWorker, type RunningWorker } from "@pns/worker";
import type { ApiEnv } from "./config/env";
import { reportToSentry } from "./observability/sentry";

export const DATABASE = Symbol("DATABASE");
export const WORKER = Symbol("WORKER");

type Config = ConfigService<ApiEnv, true>;

/**
 * Refuses to start when `DATABASE_URL`'s login could skip row level security: a
 * superuser, a BYPASSRLS role or a table owner (spec 0003). It must be `pns_app`.
 */
export async function assertRestrictedLogin(db: Database): Promise<void> {
  const { login, problems: found } = await db.checkLogin();
  // Exactly pns_app: the relay login would pass the RLS checks but has other grants.
  const problems = login === APP_ROLE ? found : [...found, `is not ${APP_ROLE}`];
  if (problems.length > 0) {
    await db.close();
    throw new Error(
      `DATABASE_URL must use the app login (pns_app); "${login}" ${problems.join(", ")}. ` +
        "Row level security would not apply.",
    );
  }
}

/**
 * Refuses to start when the auth pool (`DATABASE_AUTH_URL`, ADR 0005) is missing,
 * is not `pns_auth`, or could reach more than the auth tables: a superuser, a
 * BYPASSRLS role, a member of either, or a table owner (spec 0009 AC-17).
 */
export async function assertAuthLogin(db: Database): Promise<void> {
  const check = await db.checkAuthLogin();
  const login = check?.login ?? "none";
  const found = check?.problems ?? ["is not configured"];
  const problems = check && login !== AUTH_ROLE ? [...found, `is not ${AUTH_ROLE}`] : found;
  if (problems.length > 0) {
    await db.close();
    throw new Error(
      `DATABASE_AUTH_URL must use the auth login (pns_auth); "${login}" ${problems.join(", ")}.`,
    );
  }
}

/** Database pool and job queue, shared by every module. Closed on shutdown. */
@Global()
@Module({
  providers: [
    {
      provide: DATABASE,
      inject: [ConfigService],
      useFactory: async (config: Config) => {
        const db = new Database({
          connectionString: config.get("DATABASE_URL"),
          poolMax: config.get("DATABASE_POOL_MAX"),
          applicationName: "pns-api",
          authConnectionString: config.get("DATABASE_AUTH_URL"),
        });
        await assertRestrictedLogin(db);
        await assertAuthLogin(db);
        return db;
      },
    },
    {
      provide: WORKER,
      inject: [ConfigService],
      useFactory: async (config: Config) => {
        const logger = new Logger("Worker");
        return startWorker({
          connectionString: config.get("DATABASE_URL"),
          poolMax: config.get("DATABASE_POOL_MAX"),
          // The API only sends; apps/worker consumes, unless WORKER_IN_PROCESS is on.
          consume: config.get("WORKER_IN_PROCESS"),
          relayConnectionString: config.get("DATABASE_RELAY_URL"),
          // The daily auth sweep opens one short lived pns_auth connection (ADR 0005).
          authConnectionString: config.get("DATABASE_AUTH_URL"),
          // Dead letters go to Sentry as well as the log (spec 0006 AC-10, spec 0007 AC-9).
          reporter: { report: reportToSentry },
          logger: {
            info: (message, meta) => logger.log({ message, ...meta }),
            error: (message, meta) => logger.error({ message, ...meta }),
          },
        });
      },
    },
  ],
  exports: [DATABASE, WORKER],
})
export class InfraModule implements OnApplicationShutdown {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(WORKER) private readonly worker: RunningWorker,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await this.worker.stop();
    await this.db.close();
  }
}
