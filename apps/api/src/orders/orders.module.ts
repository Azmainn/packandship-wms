import { Module } from "@nestjs/common";
import { OrderDetailController } from "./order-detail.controller";
import { OrderDetailService } from "./order-detail.service";
import { UnreadableReports } from "./order-reader";
import { OrdersController } from "./orders.controller";
import { OrdersService } from "./orders.service";

/** Orders over HTTP (spec 0016). The rules and every write live in `@pns/db`'s order functions. */
@Module({
  controllers: [OrdersController, OrderDetailController],
  providers: [OrdersService, OrderDetailService, UnreadableReports],
})
export class OrdersModule {}
