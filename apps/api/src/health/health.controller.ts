import { Controller, Get, Inject } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { HealthCheck, HealthCheckService, HealthIndicatorService } from "@nestjs/terminus";
import type { Database } from "@pns/db";
import { releaseOf } from "@pns/shared";
import type { RunningWorker } from "@pns/worker";
import type { ApiEnv } from "../config/env";
import { Public } from "../auth/decorators";
import { DATABASE, WORKER } from "../infra.module";

/** `GET /api/health`: checks Postgres (app and auth logins) and the job queue. No auth; returns no tenant data. */
@Public()
@Controller("health")
export class HealthController {
  constructor(
    @Inject(HealthCheckService) private readonly health: HealthCheckService,
    @Inject(HealthIndicatorService) private readonly indicators: HealthIndicatorService,
    @Inject(DATABASE) private readonly db: Database,
    @Inject(WORKER) private readonly worker: RunningWorker,
    @Inject(ConfigService) private readonly config: ConfigService<ApiEnv, true>,
  ) {}

  @Get()
  @HealthCheck()
  async check() {
    const result = await this.health.check([
      async () => {
        const indicator = this.indicators.check("database");
        try {
          await this.db.ping();
          return indicator.up();
        } catch {
          return indicator.down({ message: "unreachable" });
        }
      },
      async () => {
        // Every signed in request needs the auth login (ADR 0005), so it is checked
        // after boot too.
        const indicator = this.indicators.check("auth");
        try {
          await this.db.pingAuth();
          return indicator.up();
        } catch {
          return indicator.down({ message: "unreachable" });
        }
      },
      async () => {
        const indicator = this.indicators.check("queue");
        return (await this.worker.queue.isHealthy())
          ? indicator.up()
          : indicator.down({ message: "not started" });
      },
    ]);
    // Which build answered (spec 0007, AC-10): env and short commit, nothing else.
    return {
      ...result,
      release: releaseOf({
        DEPLOY_ENV: this.config.get("DEPLOY_ENV", { infer: true }),
        RENDER_GIT_COMMIT: this.config.get("RENDER_GIT_COMMIT", { infer: true }),
      }),
    };
  }
}
