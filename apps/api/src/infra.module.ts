import { Global, Inject, Logger, Module, type OnApplicationShutdown } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Database } from "@pns/db";
import { startWorker, type RunningWorker } from "@pns/worker";
import type { ApiEnv } from "./config/env";

export const DATABASE = Symbol("DATABASE");
export const WORKER = Symbol("WORKER");

type Config = ConfigService<ApiEnv, true>;

/** Database pool and job queue, shared by every module. Closed on shutdown. */
@Global()
@Module({
  providers: [
    {
      provide: DATABASE,
      inject: [ConfigService],
      useFactory: (config: Config) =>
        new Database({
          connectionString: config.get("DATABASE_URL"),
          poolMax: config.get("DATABASE_POOL_MAX"),
          applicationName: "pns-api",
        }),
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
