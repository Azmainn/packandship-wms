import { Module } from "@nestjs/common";
import { OrderDetailController } from "./order-detail.controller";
import { OrderDetailService } from "./order-detail.service";
import { OrderEditController } from "./order-edit.controller";
import { OrderEditService } from "./order-edit.service";
import { UnreadableReports } from "./order-reader";
import { OrderViewsController } from "./order-views.controller";
import { OrderViewsService } from "./order-views.service";
import { OrdersController } from "./orders.controller";
import { OrdersService } from "./orders.service";

/** Orders over HTTP (spec 0016). The rules and every write live in `@pns/db`'s order functions. */
@Module({
  // Fixed paths (`counts`, `views`) come before the controllers of `/orders/:id`.
  controllers: [OrdersController, OrderViewsController, OrderDetailController, OrderEditController],
  providers: [
    OrdersService,
    OrderViewsService,
    OrderDetailService,
    OrderEditService,
    UnreadableReports,
  ],
})
export class OrdersModule {}
