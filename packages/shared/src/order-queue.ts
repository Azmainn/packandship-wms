import { z } from "zod";

// The Orders queue (spec 0020). The web imports this one file (`@pns/shared/order-queue`).

/** The lists a saved view can belong to. The database checks the same list. */
export const SAVED_VIEW_SURFACES = ["orders"] as const;

/** `GET /api/v1/orders/counts` (AC-5): how many orders the two work tabs hold. */
export const orderCountsSchema = z.object({
  ready: z.number().int().min(0),
  hold: z.number().int().min(0),
});
export type OrderCounts = z.infer<typeof orderCountsSchema>;
