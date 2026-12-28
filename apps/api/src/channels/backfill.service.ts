import { Inject, Injectable, Logger } from "@nestjs/common";
import { type Database, schema as s, startBackfillRun, type SyncRunRow } from "@pns/db";
import { type BackfillInput, type SyncRun, syncRunSchema, syncRunsSchema } from "@pns/shared";
import { desc, eq } from "drizzle-orm";
import type { z } from "zod";
import type { RequestAuth } from "../auth/request-auth";
import { DATABASE } from "../infra.module";
import { answering } from "./channel-errors";
import { requireStore } from "./require-store";

/** A store's backfill and its runs (spec 0022 AC-14). The job does the reading. */
@Injectable()
export class BackfillService {
  readonly #log = new Logger("Channels");

  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** `POST .../backfill`: starts a run and answers with it. */
  async start(
    actor: RequestAuth,
    clientId: string,
    storeId: string,
    { from }: BackfillInput,
  ): Promise<SyncRun> {
    const ref = { orgId: actor.scope.orgId, clientId, storeId };
    const run = await answering(
      this.db.withScope(actor.scope, (tx) =>
        startBackfillRun(tx, ref, { fromDate: from, startedBy: actor.userId }),
      ),
    );
    this.#log.log({ event: "store.backfill_requested", ...ref, runId: run.id });
    return toRun(run);
  }

  /** `GET .../sync-runs`: the newest runs of every kind. */
  runs(
    actor: RequestAuth,
    clientId: string,
    storeId: string,
    limit: number,
  ): Promise<z.infer<typeof syncRunsSchema>> {
    return answering(
      this.db.withScope(actor.scope, async (tx) => {
        await requireStore(tx, clientId, storeId);
        const rows = await tx
          .select()
          .from(s.syncRuns)
          .where(eq(s.syncRuns.storeId, storeId))
          .orderBy(desc(s.syncRuns.startedAt), desc(s.syncRuns.id))
          .limit(limit);
        return syncRunsSchema.parse({ items: rows.map(toRun) });
      }),
    );
  }
}

const toRun = ({ fromDate, startedAt, finishedAt, ...row }: SyncRunRow): SyncRun =>
  syncRunSchema.parse({
    ...row,
    from: fromDate,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt?.toISOString() ?? null,
  });
