import { Global, Inject, Logger, Module, type OnApplicationShutdown } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  assertAuthLogin,
  assertRestrictedLogin,
  createDataProtection,
  Database,
  type DataProtection,
} from "@pns/db";
import { type ChannelConnector, createShopifyConnector } from "@pns/integrations-shopify";
import { startWorker, type RunningWorker, webhookAddress } from "@pns/worker";
import type { ApiEnv } from "./config/env";
import { BackgroundWork } from "./common/background";
import { reportToSentry } from "./observability/sentry";

export const DATABASE = Symbol("DATABASE");
export const WORKER = Symbol("WORKER");
/** Encrypts and reads customer details. The only reader of the two data keys (spec 0016). */
export const DATA_PROTECTION = Symbol("DATA_PROTECTION");

/** How sales channels are reached (spec 0022). Tests put a made up one here. */
export const CHANNEL_CONNECTOR = Symbol("CHANNEL_CONNECTOR");

type Config = ConfigService<ApiEnv, true>;

/** Database pool, job queue and data keys, shared by every module. Closed on shutdown. */
@Global()
@Module({
  providers: [
    BackgroundWork,
    {
      provide: DATABASE,
      inject: [ConfigService],
      useFactory: async (config: Config) => {
        const logger = new Logger("Database");
        const db = new Database({
          connectionString: config.get("DATABASE_URL"),
          poolMax: config.get("DATABASE_POOL_MAX"),
          applicationName: "pns-api",
          authConnectionString: config.get("DATABASE_AUTH_URL"),
          onConnectionLost: (error) =>
            logger.warn({ message: "database connection lost", error: error.message }),
        });
        await assertRestrictedLogin(db);
        await assertAuthLogin(db);
        return db;
      },
    },
    {
      provide: DATA_PROTECTION,
      inject: [ConfigService],
      useFactory: (config: Config): DataProtection =>
        createDataProtection({
          encryptionKeys: config.get("DATA_ENCRYPTION_KEYS"),
          indexKey: config.get("DATA_INDEX_KEY"),
        }),
    },
    { provide: CHANNEL_CONNECTOR, useFactory: () => createShopifyConnector() },
    {
      provide: WORKER,
      inject: [ConfigService, DATA_PROTECTION, CHANNEL_CONNECTOR],
      useFactory: async (
        config: Config,
        protection: DataProtection,
        connector: ChannelConnector,
      ) => {
        const logger = new Logger("Worker");
        return startWorker({
          connectionString: config.get("DATABASE_URL"),
          poolMax: config.get("DATABASE_POOL_MAX"),
          // The API only sends; apps/worker consumes, unless WORKER_IN_PROCESS is on.
          consume: config.get("WORKER_IN_PROCESS"),
          relayConnectionString: config.get("DATABASE_RELAY_URL"),
          // The daily auth sweep opens one short lived pns_auth connection (ADR 0005).
          authConnectionString: config.get("DATABASE_AUTH_URL"),
          // Reads products and renews tokens of connected stores (spec 0022).
          channels: {
            protection,
            connector,
            // Where the stores send their messages (spec 0026 AC-11).
            webhookAddress: webhookAddress(config.get("WEB_ORIGIN")),
          },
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
  exports: [DATABASE, DATA_PROTECTION, CHANNEL_CONNECTOR, WORKER, BackgroundWork],
})
export class InfraModule implements OnApplicationShutdown {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(WORKER) private readonly worker: RunningWorker,
    @Inject(BackgroundWork) private readonly background: BackgroundWork,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    // Requests have ended; what they left running still needs the database.
    await this.background.finish();
    try {
      await this.worker.stop();
    } finally {
      await this.db.close();
    }
  }
}
