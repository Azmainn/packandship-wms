import { Module } from "@nestjs/common";
import { OrderActionsController } from "./order-actions.controller";
import { OrderActionsService } from "./order-actions.service";
import { OrderBulkController } from "./order-bulk.controller";
import { OrdersBySkuService } from "./order-by-sku.service";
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
  // Fixed paths (`counts`, `by-sku`, `views`, `bulk`) come before the controllers of `/orders/:id`.
  controllers: [
    OrdersController,
    OrderViewsController,
    OrderBulkController,
    OrderDetailController,
    OrderEditController,
    OrderActionsController,
  ],
  providers: [
    OrdersService,
    OrdersBySkuService,
    OrderViewsService,
    OrderDetailService,
    OrderEditService,
    OrderActionsService,
    UnreadableReports,
  ],
})
export class OrdersModule {}
