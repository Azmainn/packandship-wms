import { z } from "zod";
import {
  checkCorrection,
  STOCK_DIRECTIONS,
  STOCK_LINES_MAX,
  STOCK_REASON_CODES,
  stockId,
  stockNote,
  stockQuantity,
} from "./movement";

/**
 * `POST /api/v1/stock/opening` body. Strict: an org, a location or an actor in the body is
 * refused. `clientId` only names a client; the service accepts it when it is in scope.
 */
export const openingStockInputSchema = z.strictObject({
  clientId: stockId,
  lines: z
    .array(z.strictObject({ skuId: stockId, quantity: stockQuantity }))
    .min(1)
    .max(STOCK_LINES_MAX)
    .superRefine((lines, ctx) => {
      const seen = new Set<string>();
      lines.forEach(({ skuId }, index) => {
        if (seen.has(skuId)) {
          ctx.addIssue({ code: "custom", message: "Listed twice", path: [index, "skuId"] });
        }
        seen.add(skuId);
      });
    }),
});
export type OpeningStockInput = z.output<typeof openingStockInputSchema>;

/**
 * `POST /api/v1/stock/adjustments` body (spec 0017 AC-10).
 * @public Slice 2 of spec 0017 adds the route and the form that use it.
 */
export const stockCorrectionInputSchema = z
  .strictObject({
    skuId: stockId,
    direction: z.enum(STOCK_DIRECTIONS),
    quantity: stockQuantity,
    reason: z.enum(STOCK_REASON_CODES),
    note: stockNote,
  })
  .superRefine((v, ctx) => checkCorrection(v, ctx, { direction: "direction", note: "note" }));
