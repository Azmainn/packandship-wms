import { Body, Controller, Get, Inject, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import { backfillInputSchema, syncRunsQuerySchema } from "@pns/shared";
import { Can } from "../auth/decorators";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { parseInput } from "../common/errors";
import { BackfillService } from "./backfill.service";

/** Bringing in a store's open orders, and how each reading of it went (spec 0022): admins only. */
@Controller("v1/clients/:id/stores/:storeId")
export class BackfillController {
  constructor(@Inject(BackfillService) private readonly backfill: BackfillService) {}

  @Post("backfill")
  @Can("clients.manage")
  start(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("storeId", ParseUUIDPipe) storeId: string,
    @Body() body: unknown,
  ) {
    return this.backfill.start(auth, id, storeId, parseInput(backfillInputSchema, body));
  }

  @Get("sync-runs")
  @Can("clients.manage")
  runs(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("storeId", ParseUUIDPipe) storeId: string,
    @Query() query: unknown,
  ) {
    return this.backfill.runs(auth, id, storeId, parseInput(syncRunsQuerySchema, query).limit);
  }
}
