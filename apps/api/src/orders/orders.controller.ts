import { Body, Controller, Get, Headers, HttpCode, Inject, Post, Query, Res } from "@nestjs/common";
import {
  manualOrderInputSchema,
  orderFilterQuerySchema,
  orderSearchInputSchema,
  ordersBySkuQuerySchema,
} from "@pns/shared";
import type { Response } from "express";
import { z } from "zod";
import { Can } from "../auth/decorators";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { pageQuerySchema } from "../common/cursor";
import { parseInput } from "../common/errors";
import { IDEMPOTENCY_KEY_HEADER, idempotencyKey } from "../common/idempotency-key";
import { OrdersBySkuService } from "./order-by-sku.service";
import { OrdersService } from "./orders.service";

const clientQuerySchema = z.object({ clientId: z.uuid().optional() });
const listQuerySchema = pageQuerySchema.and(orderFilterQuerySchema);

/** Orders (spec 0016): admins, supervisors and client admins enter them, every role reads. */
@Controller("v1/orders")
export class OrdersController {
  constructor(
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(OrdersBySkuService) private readonly bySkuGroups: OrdersBySkuService,
  ) {}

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

  /** How many orders wait on Ready to ship and on On hold (spec 0020 AC-5). */
  @Get("counts")
  @Can("orders.read")
  counts(@CurrentAuth() auth: RequestAuth, @Query() query: unknown) {
    return this.orders.counts(auth, parseInput(clientQuerySchema, query).clientId);
  }

  /** What the Store filter offers (spec 0020 AC-8). */
  @Get("stores")
  @Can("orders.read")
  stores(@CurrentAuth() auth: RequestAuth, @Query() query: unknown) {
    return this.orders.stores(auth, parseInput(clientQuerySchema, query).clientId);
  }

  /** The Ready to ship orders of one product each, per product (spec 0027 AC-1). */
  @Get("by-sku")
  @Can("orders.read")
  bySku(@CurrentAuth() auth: RequestAuth, @Query() query: unknown) {
    return this.bySkuGroups.groups(auth, parseInput(ordersBySkuQuerySchema, query));
  }

  /** A read: the words travel in the body so that no URL or log ever holds them (AC-12). */
  @Post("search")
  @Can("orders.read")
  @HttpCode(200)
  search(@CurrentAuth() auth: RequestAuth, @Body() body: unknown) {
    const { text, ...filter } = parseInput(orderSearchInputSchema, body);
    return this.orders.list(auth, filter, text);
  }
}
