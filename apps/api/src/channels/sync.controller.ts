import { Body, Controller, Get, HttpCode, Inject, Post, Query } from "@nestjs/common";
import { storeSyncInputSchema, storeSyncQuerySchema } from "@pns/shared";
import { Can } from "../auth/decorators";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { parseInput } from "../common/errors";
import { SyncService } from "./sync.service";

/** "Sync orders" and when the stores were last synced (spec 0026 AC-13): admins and supervisors. */
@Controller("v1/stores/sync")
export class SyncController {
  constructor(@Inject(SyncService) private readonly sync: SyncService) {}

  @Get()
  @Can("stores.sync")
  status(@CurrentAuth() auth: RequestAuth, @Query() query: unknown) {
    return this.sync.status(auth, parseInput(storeSyncQuerySchema, query));
  }

  @Post()
  @Can("stores.sync")
  @HttpCode(200)
  start(@CurrentAuth() auth: RequestAuth, @Body() body: unknown) {
    return this.sync.start(auth, parseInput(storeSyncInputSchema, body ?? {}));
  }
}
