import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
} from "@nestjs/common";
import {
  cancellationDeclineInputSchema,
  cancellationRequestInputSchema,
  orderCancelInputSchema,
  orderHoldInputSchema,
  orderReleaseInputSchema,
} from "@pns/shared";
import { Can } from "../auth/decorators";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { parseInput } from "../common/errors";
import { IDEMPOTENCY_KEY_HEADER, idempotencyKey } from "../common/idempotency-key";
import { OrderActionsService } from "./order-actions.service";

/** Stopping one order and ending the stop (spec 0023). Every route answers the order. */
@Controller("v1/orders/:id")
export class OrderActionsController {
  constructor(@Inject(OrderActionsService) private readonly actions: OrderActionsService) {}

  @Post("hold")
  @Can("orders.hold")
  @HttpCode(200)
  hold(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Headers(IDEMPOTENCY_KEY_HEADER) key: unknown,
    @Body() body: unknown,
  ) {
    return this.actions.hold(auth, id, idempotencyKey(key), parseInput(orderHoldInputSchema, body));
  }

  @Post("release")
  @Can("orders.release")
  @HttpCode(200)
  release(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Headers(IDEMPOTENCY_KEY_HEADER) key: unknown,
    @Body() body: unknown,
  ) {
    return this.actions.release(
      auth,
      id,
      idempotencyKey(key),
      parseInput(orderReleaseInputSchema, body),
    );
  }

  /** Also how a client's request is confirmed (AC-6). */
  @Post("cancel")
  @Can("orders.cancel")
  @HttpCode(200)
  cancel(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Headers(IDEMPOTENCY_KEY_HEADER) key: unknown,
    @Body() body: unknown,
  ) {
    return this.actions.cancel(
      auth,
      id,
      idempotencyKey(key),
      parseInput(orderCancelInputSchema, body),
    );
  }

  @Post("cancellation-request")
  @Can("orders.request_cancel")
  @HttpCode(200)
  requestCancellation(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Headers(IDEMPOTENCY_KEY_HEADER) key: unknown,
    @Body() body: unknown,
  ) {
    return this.actions.requestCancellation(
      auth,
      id,
      idempotencyKey(key),
      parseInput(cancellationRequestInputSchema, body),
    );
  }

  @Post("cancellation-request/decline")
  @Can("orders.cancel")
  @HttpCode(200)
  decline(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Headers(IDEMPOTENCY_KEY_HEADER) key: unknown,
    @Body() body: unknown,
  ) {
    return this.actions.decline(
      auth,
      id,
      idempotencyKey(key),
      parseInput(cancellationDeclineInputSchema, body),
    );
  }
}
