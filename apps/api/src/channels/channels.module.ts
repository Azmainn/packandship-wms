import { Module } from "@nestjs/common";
import { BackfillController } from "./backfill.controller";
import { BackfillService } from "./backfill.service";
import { ConnectionController } from "./connection.controller";
import { ConnectionService } from "./connection.service";
import { ExceptionsController } from "./exceptions.controller";
import { ExceptionsService } from "./exceptions.service";
import { MappingsController } from "./mappings.controller";
import { MappingsService } from "./mappings.service";
import { SyncController } from "./sync.controller";
import { SyncService } from "./sync.service";
import { WebhookController } from "./webhook.controller";
import { WebhookService } from "./webhook.service";

/**
 * A client's store at its sales channel: connection, product matching and old orders (spec 0022),
 * and keeping its orders in line with it (spec 0026).
 */
@Module({
  controllers: [
    ConnectionController,
    MappingsController,
    BackfillController,
    SyncController,
    WebhookController,
    ExceptionsController,
  ],
  providers: [
    ConnectionService,
    MappingsService,
    BackfillService,
    SyncService,
    WebhookService,
    ExceptionsService,
  ],
})
export class ChannelsModule {}
