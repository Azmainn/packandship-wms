import { Module } from "@nestjs/common";
import { ConnectionController } from "./connection.controller";
import { ConnectionService } from "./connection.service";
import { MappingsController } from "./mappings.controller";
import { MappingsService } from "./mappings.service";

/** A client's store at its sales channel: the connection and the product matching (spec 0022). */
@Module({
  controllers: [ConnectionController, MappingsController],
  providers: [ConnectionService, MappingsService],
})
export class ChannelsModule {}
