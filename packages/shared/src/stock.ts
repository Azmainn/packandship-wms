import { STOCK_MOVEMENT_TYPES, STOCK_REASON_CODES } from "@pns/domain/browser";
import { z } from "zod";

/**
 * Stock API shapes (spec 0017, API surface): every answer of `/api/v1/stock`. One shape for
 * every role: no money, no customer details. A field not named here never leaves (see
 * `users.ts`).
 */
export const stockItemSchema = z.object({
  sku: z.object({
    id: z.uuid(),
    sku: z.string(),
    name: z.string(),
    imageUrl: z.string().nullable(),
  }),
  client: z.object({ id: z.uuid(), code: z.string(), name: z.string() }),
  /** The sum over every location. */
  onHand: z.number().int(),
  /** Units set aside for orders (spec 0021). */
  reserved: z.number().int().min(0),
  /** What a new order can take: sellable, less reserved, less safety stock. Never below zero. */
  available: z.number().int().min(0),
  /** Units that no order takes. */
  safetyStock: z.number().int().min(0),
  /** False until the product's first movement: "Not counted", which is not zero. */
  counted: z.boolean(),
  /** False when a post would be refused: archived, or the client is archived or shipping only. */
  postable: z.boolean(),
});
export type StockItem = z.infer<typeof stockItemSchema>;

export const stockListSchema = z.object({
  items: z.array(stockItemSchema),
  nextCursor: z.string().nullable(),
});
export type StockList = z.infer<typeof stockListSchema>;

/** `POST /api/v1/stock/opening`. A repeat answers the first post's counts. */
export const openingStockResultSchema = z.object({
  repeated: z.boolean(),
  lineCount: z.number().int(),
  unitCount: z.number().int(),
});
export type OpeningStockResult = z.infer<typeof openingStockResultSchema>;

/** `POST /api/v1/stock/adjustments`: the product as it is now, also for a repeat. */
export const stockCorrectionResultSchema = z.object({
  repeated: z.boolean(),
  item: stockItemSchema,
});

export type StockCorrectionResult = z.infer<typeof stockCorrectionResultSchema>;

/** One row of a product's history. The note is the warehouse's own words. */
const stockMovementSchema = z.object({
  id: z.uuid(),
  type: z.enum(STOCK_MOVEMENT_TYPES),
  direction: z.enum(["in", "out"]),
  quantity: z.number().int(),
  reason: z.enum(STOCK_REASON_CODES).nullable(),
  note: z.string().nullable(),
  /** Null when the system did it. */
  actor: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  createdAt: z.iso.datetime({ offset: true }),
});
export type StockMovement = z.infer<typeof stockMovementSchema>;

/** `GET /api/v1/stock/:skuId/movements`, newest first. */
export const stockMovementListSchema = z.object({
  items: z.array(stockMovementSchema),
  nextCursor: z.string().nullable(),
});
export type StockMovementList = z.infer<typeof stockMovementListSchema>;
