import { Body, Controller, Headers, Inject, Param, ParseUUIDPipe, Put } from "@nestjs/common";
import {
  orderLinesInputSchema,
  orderLineSkuInputSchema,
  orderShipToInputSchema,
} from "@pns/shared";
import { Can } from "../auth/decorators";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { parseInput } from "../common/errors";
import { IDEMPOTENCY_KEY_HEADER, idempotencyKey } from "../common/idempotency-key";
import { OrderEditService } from "./order-edit.service";

/**
 * Editing an order, one part per save (specs 0019 and 0028). Each answers the order. A key is
 * for one save: sent again it answers the order as it is and writes nothing, whatever its body.
 */
@Controller("v1/orders/:id")
export class OrderEditController {
  constructor(@Inject(OrderEditService) private readonly edits: OrderEditService) {}

  @Put("ship-to")
  @Can("orders.edit")
  replaceAddress(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Headers(IDEMPOTENCY_KEY_HEADER) key: unknown,
    @Body() body: unknown,
  ) {
    return this.edits.replaceAddress(
      auth,
      id,
      idempotencyKey(key),
      parseInput(orderShipToInputSchema, body),
    );
  }

  @Put("lines")
  @Can("orders.edit")
  changeLines(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Headers(IDEMPOTENCY_KEY_HEADER) key: unknown,
    @Body() body: unknown,
  ) {
    return this.edits.changeLines(
      auth,
      id,
      idempotencyKey(key),
      parseInput(orderLinesInputSchema, body),
    );
  }

  @Put("lines/:lineId/sku")
  @Can("orders.edit")
  matchLine(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("lineId", ParseUUIDPipe) lineId: string,
    @Headers(IDEMPOTENCY_KEY_HEADER) key: unknown,
    @Body() body: unknown,
  ) {
    return this.edits.matchLine(
      auth,
      { orderId: id, lineId },
      idempotencyKey(key),
      parseInput(orderLineSkuInputSchema, body),
    );
  }
}
