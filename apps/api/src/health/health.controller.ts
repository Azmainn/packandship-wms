import { Controller, Get, Inject } from "@nestjs/common";
import { HealthCheck, HealthCheckService, HealthIndicatorService } from "@nestjs/terminus";
import type { Database } from "@pns/db";
import type { RunningWorker } from "@pns/worker";
import { Public } from "../auth/decorators";
import { DATABASE, WORKER } from "../infra.module";

/** `GET /api/health`: checks Postgres and the job queue. No auth; returns no tenant data. */
@Public()
@Controller("health")
export class HealthController {
  constructor(
    @Inject(HealthCheckService) private readonly health: HealthCheckService,
    @Inject(HealthIndicatorService) private readonly indicators: HealthIndicatorService,
    @Inject(DATABASE) private readonly db: Database,
    @Inject(WORKER) private readonly worker: RunningWorker,
  ) {}

  @Get()
  @HealthCheck()
  check() {
    return this.health.check([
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
        const indicator = this.indicators.check("queue");
        return (await this.worker.queue.isHealthy())
          ? indicator.up()
          : indicator.down({ message: "not started" });
      },
    ]);
  }
}
