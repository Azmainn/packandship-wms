import { z } from "zod";

// The worker runs in the API's process and gets to an order or a product in its own time (spec
// 0021), so its line may fall into any test that watches the log. A test that says exactly what
// a request logs leaves out these lines, whole and with no other field, and only these. A test
// that looks for a private value reads every line.

const orderSettled = z.strictObject({
  message: z.literal("order stock settled"),
  orderId: z.uuid(),
  outcome: z.string(),
});

const count = z.int().min(0);
const productSettled = z.strictObject({
  message: z.literal("product stock settled"),
  skuId: z.uuid(),
  takenBack: count,
  filled: count,
  skipped: count,
  failed: z.literal(0),
});

/** Whether a logged entry says that the worker checked one order for stock. */
export const isOrderSettledLine = (entry: unknown): boolean =>
  orderSettled.safeParse(entry).success;

/** Whether a logged entry says that the worker handed out one product's stock, with no failure. */
export const isProductSettledLine = (entry: unknown): boolean =>
  productSettled.safeParse(entry).success;
