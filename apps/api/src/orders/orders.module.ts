import { Module } from "@nestjs/common";
import { OrderDetailController } from "./order-detail.controller";
import { OrderDetailService } from "./order-detail.service";
import { OrderEditController } from "./order-edit.controller";
import { OrderEditService } from "./order-edit.service";
import { UnreadableReports } from "./order-reader";
import { OrdersController } from "./orders.controller";
import { OrdersService } from "./orders.service";

/** Orders over HTTP (spec 0016). The rules and every write live in `@pns/db`'s order functions. */
@Module({
  controllers: [OrdersController, OrderDetailController, OrderEditController],
  providers: [OrdersService, OrderDetailService, OrderEditService, UnreadableReports],
})
export class OrdersModule {}
