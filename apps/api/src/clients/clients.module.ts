import { Module } from "@nestjs/common";
import { ClientsController } from "./clients.controller";
import { ClientsService } from "./clients.service";
import { StoresController } from "./stores.controller";
import { StoresService } from "./stores.service";

/** Clients: create and read (spec 0009), edit and status commands, and their stores (spec 0015). */
@Module({
  controllers: [ClientsController, StoresController],
  providers: [ClientsService, StoresService],
})
export class ClientsModule {}
