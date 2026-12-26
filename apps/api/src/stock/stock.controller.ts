import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from "@nestjs/common";
import { openingStockInputSchema, stockCorrectionInputSchema } from "@pns/domain";
import type { Response } from "express";
import { z } from "zod";
import { Can } from "../auth/decorators";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { pageQuerySchema } from "../common/cursor";
import { parseInput } from "../common/errors";
import { IDEMPOTENCY_KEY_HEADER, idempotencyKey } from "../common/idempotency-key";
import { productSearchText } from "../common/product-search";
import { StockService } from "./stock.service";

const listQuerySchema = pageQuerySchema.extend({
  clientId: z.uuid().optional(),
  q: productSearchText,
  filter: z.literal("uncounted").optional(),
});
export type StockListQuery = z.output<typeof listQuerySchema>;

/**
 * Stock (spec 0017): every role reads what is in its scope, warehouse staff count and see the
 * history, supervisors and admins correct.
 */
@Controller("v1/stock")
export class StockController {
  constructor(@Inject(StockService) private readonly stock: StockService) {}

  @Get()
  @Can("stock.read")
  list(@CurrentAuth() auth: RequestAuth, @Query() query: unknown) {
    return this.stock.list(auth, parseInput(listQuerySchema, query));
  }

  @Get(":skuId")
  @Can("stock.read")
  get(@CurrentAuth() auth: RequestAuth, @Param("skuId", ParseUUIDPipe) skuId: string) {
    return this.stock.get(auth, skuId);
  }

  @Get(":skuId/movements")
  @Can("stock.work")
  movements(
    @CurrentAuth() auth: RequestAuth,
    @Param("skuId", ParseUUIDPipe) skuId: string,
    @Query() query: unknown,
  ) {
    return this.stock.movements(auth, skuId, parseInput(pageQuerySchema, query));
  }

  /** `201` for a new post, `200` for a repeat of the same request. */
  @Post("opening")
  @Can("stock.work")
  async open(
    @CurrentAuth() auth: RequestAuth,
    @Headers(IDEMPOTENCY_KEY_HEADER) key: unknown,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.stock.open(
      auth,
      idempotencyKey(key),
      parseInput(openingStockInputSchema, body),
    );
    res.status(result.repeated ? 200 : 201);
    return result;
  }

  /** `201` for a new correction, `200` for a repeat of the same request. */
  @Post("adjustments")
  @Can("stock.approve")
  async correct(
    @CurrentAuth() auth: RequestAuth,
    @Headers(IDEMPOTENCY_KEY_HEADER) key: unknown,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.stock.correct(
      auth,
      idempotencyKey(key),
      parseInput(stockCorrectionInputSchema, body),
    );
    res.status(result.repeated ? 200 : 201);
    return result;
  }
}
