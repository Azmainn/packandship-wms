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
import { openingStockInputSchema } from "@pns/domain";
import type { Response } from "express";
import { z } from "zod";
import { Can } from "../auth/decorators";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { pageQuerySchema } from "../common/cursor";
import { parseInput } from "../common/errors";
import { StockService } from "./stock.service";

const listQuerySchema = pageQuerySchema.extend({
  clientId: z.uuid().optional(),
  // Postgres text cannot hold NUL; an empty search is no search.
  q: z
    .string()
    .trim()
    .max(100)
    .refine((q) => !q.includes("\0"))
    .optional(),
  filter: z.literal("uncounted").optional(),
});
export type StockListQuery = z.output<typeof listQuerySchema>;

/**
 * The `idempotency-key` header, a UUID. An inline copy of the rule of spec 0016 AC-8 until
 * `common/idempotency-key.ts` is on `main`; the PR that merges second removes it.
 */
const keyHeaderSchema = z.object({ "idempotency-key": z.uuid() });
const requestKey = (header: string | undefined) =>
  parseInput(keyHeaderSchema, { "idempotency-key": header })["idempotency-key"];

/** Stock (spec 0017): every role reads what is in its scope, warehouse staff count. */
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

  /** `201` for a new post, `200` for a repeat of the same request. */
  @Post("opening")
  @Can("stock.work")
  async open(
    @CurrentAuth() auth: RequestAuth,
    @Headers("idempotency-key") key: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.stock.open(
      auth,
      requestKey(key),
      parseInput(openingStockInputSchema, body),
    );
    res.status(result.repeated ? 200 : 201);
    return result;
  }
}
