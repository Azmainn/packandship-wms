import { Body, Controller, Headers, HttpCode, Inject, Post } from "@nestjs/common";
import { orderBulkHoldInputSchema, orderBulkReleaseInputSchema } from "@pns/shared";
import { Can } from "../auth/decorators";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { parseInput } from "../common/errors";
import { IDEMPOTENCY_KEY_HEADER, idempotencyKey } from "../common/idempotency-key";
import { OrderActionsService } from "./order-actions.service";

/**
 * One action on up to 100 orders (spec 0023 AC-10). The answer is `200` with a result per order.
 * `OrdersModule` lists this controller before those of `/orders/:id`, which match `bulk` too.
 */
@Controller("v1/orders/bulk")
export class OrderBulkController {
  constructor(@Inject(OrderActionsService) private readonly actions: OrderActionsService) {}

  @Post("hold")
  @Can("orders.hold")
  @HttpCode(200)
  hold(
    @CurrentAuth() auth: RequestAuth,
    @Headers(IDEMPOTENCY_KEY_HEADER) key: unknown,
    @Body() body: unknown,
  ) {
    return this.actions.bulkHold(
      auth,
      idempotencyKey(key),
      parseInput(orderBulkHoldInputSchema, body),
    );
  }

  @Post("release")
  @Can("orders.release")
  @HttpCode(200)
  release(
    @CurrentAuth() auth: RequestAuth,
    @Headers(IDEMPOTENCY_KEY_HEADER) key: unknown,
    @Body() body: unknown,
  ) {
    return this.actions.bulkRelease(
      auth,
      idempotencyKey(key),
      parseInput(orderBulkReleaseInputSchema, body),
    );
  }
}
