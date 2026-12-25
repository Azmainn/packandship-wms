import { HANDLING_FLAGS, SKU_STATUSES } from "@pns/domain/browser";
import { z } from "zod";

/**
 * Product API shapes (spec 0014, API surface): every answer of `/api/v1/skus`. One shape
 * for every role: no money, no customer details. A field not named here never leaves
 * (see `users.ts`).
 */
export const skuSchema = z.object({
  id: z.uuid(),
  client: z.object({ id: z.uuid(), code: z.string(), name: z.string() }),
  sku: z.string(),
  name: z.string(),
  imageUrl: z.string().nullable(),
  /** Live ones only, by the time they were added, then by their text. */
  barcodes: z.array(z.string()),
  weightOz: z.number().nullable(),
  lengthIn: z.number().nullable(),
  widthIn: z.number().nullable(),
  heightIn: z.number().nullable(),
  handlingFlags: z.array(z.enum(HANDLING_FLAGS)),
  reorderLevel: z.number().nullable(),
  safetyStock: z.number(),
  status: z.enum(SKU_STATUSES),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});

export const skuListSchema = z.object({
  items: z.array(skuSchema),
  nextCursor: z.string().nullable(),
});

export type Sku = z.infer<typeof skuSchema>;
export type SkuList = z.infer<typeof skuListSchema>;
