import { Module } from "@nestjs/common";
import { BackfillController } from "./backfill.controller";
import { BackfillService } from "./backfill.service";
import { ConnectionController } from "./connection.controller";
import { ConnectionService } from "./connection.service";
import { MappingsController } from "./mappings.controller";
import { MappingsService } from "./mappings.service";

/** A client's store at its sales channel: connection, product matching and old orders (spec 0022). */
@Module({
  controllers: [ConnectionController, MappingsController, BackfillController],
  providers: [ConnectionService, MappingsService, BackfillService],
})
export class ChannelsModule {}
