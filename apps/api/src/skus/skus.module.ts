import { Module } from "@nestjs/common";
import { SkusController } from "./skus.controller";
import { SkusService } from "./skus.service";

/**
 * Products (spec 0014). `SkusService` is the only writer of the catalog tables: manual
 * orders, the CSV import and the sales channels call it.
 */
@Module({
  controllers: [SkusController],
  providers: [SkusService],
  exports: [SkusService],
})
export class SkusModule {}
