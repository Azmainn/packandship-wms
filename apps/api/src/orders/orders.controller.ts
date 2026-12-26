import { Body, Controller, Get, Headers, Inject, Post, Query, Res } from "@nestjs/common";
import { manualOrderInputSchema, ORDER_TABS } from "@pns/shared";
import type { Response } from "express";
import { z } from "zod";
import { Can } from "../auth/decorators";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { pageQuerySchema } from "../common/cursor";
import { parseInput } from "../common/errors";
import { IDEMPOTENCY_KEY_HEADER, idempotencyKey } from "../common/idempotency-key";
import { OrdersService } from "./orders.service";

const listQuerySchema = pageQuerySchema.extend({
  tab: z.enum(ORDER_TABS).default("ready"),
  clientId: z.uuid().optional(),
});

/** Orders (spec 0016): admins, supervisors and client admins enter them, every role reads. */
@Controller("v1/orders")
export class OrdersController {
  constructor(@Inject(OrdersService) private readonly orders: OrdersService) {}

  /** `201` for a new order, `200` with the stored one when this key already made it. */
  @Post()
  @Can("orders.create")
  async create(
    @CurrentAuth() auth: RequestAuth,
    @Headers(IDEMPOTENCY_KEY_HEADER) key: unknown,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.orders.create(
      auth,
      idempotencyKey(key),
      parseInput(manualOrderInputSchema, body),
    );
    res.status(result.created ? 201 : 200);
    return result;
  }

  @Get()
  @Can("orders.read")
  list(@CurrentAuth() auth: RequestAuth, @Query() query: unknown) {
    return this.orders.list(auth, parseInput(listQuerySchema, query));
  }
}
