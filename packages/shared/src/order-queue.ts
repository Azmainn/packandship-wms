import {
  ORDER_STATUSES,
  ORDER_TIME_RANGES,
  type OrderStatus,
  type OrderTimeRange,
  STORE_CHANNELS,
  STORE_STATUSES,
} from "@pns/domain/browser";
import { z } from "zod";
import { ORDER_TABS } from "./orders";

// The Orders queue (spec 0020). The web imports this one file (`@pns/shared/order-queue`).

/** The lists a saved view can belong to. The database checks the same list. */
export const SAVED_VIEW_SURFACES = ["orders"] as const;

/** 1 to 10 different statuses. An unknown one breaks the whole list, at the field itself. */
const statusList = z.array(z.string()).transform((given, ctx): OrderStatus[] => {
  const known = ORDER_STATUSES.filter((status) => given.includes(status));
  if (known.length > 0 && known.length === given.length) return known;
  ctx.addIssue({ code: "custom", message: "Holds no status, a repeat or an unknown one" });
  return z.NEVER;
});

/** What narrows a list of orders beside its status (AC-6). An id is only a filter. */
const filters = {
  tab: z.enum(ORDER_TABS).default("ready"),
  clientId: z.uuid().optional(),
  storeId: z.uuid().optional(),
  range: z.enum(Object.keys(ORDER_TIME_RANGES) as OrderTimeRange[]).optional(),
  skuId: z.uuid().optional(),
};
/** The other tabs hold their own statuses, so a second list of them would fight the first. */
const statusFits = ({ tab, status }: { tab: string; status?: unknown }) =>
  status === undefined || tab === "all";
const atStatus = { path: ["status"], message: "Only with tab=all" };

/** The query of `GET /api/v1/orders`, without its paging: `status` is a comma list there. */
export const orderFilterQuerySchema = z
  .object({
    ...filters,
    status: z
      .string()
      .transform((list) => list.split(","))
      .pipe(statusList)
      .optional(),
  })
  .refine(statusFits, atStatus);

/** The longest search text. */
export const ORDER_SEARCH_MAX = 200;

/**
 * The body of `POST /api/v1/orders/search` (AC-12): a read, sent as a body so that the words, a
 * customer's own, stay out of every URL and log. Strict, so a misspelled filter is not ignored.
 */
export const orderSearchInputSchema = z
  .strictObject({
    ...filters,
    status: statusList.optional(),
    text: z
      .string()
      .trim()
      .min(1)
      .max(ORDER_SEARCH_MAX)
      .refine((text) => !text.includes("\u0000"), "Holds a character that cannot be stored"),
    cursor: z.string().max(200).optional(),
    limit: z.number().int().min(1).max(100).default(50),
  })
  .refine(statusFits, atStatus);

/** `GET /api/v1/orders/counts` (AC-5): how many orders the two work tabs hold. */
export const orderCountsSchema = z.object({
  ready: z.number().int().min(0),
  hold: z.number().int().min(0),
});
export type OrderCounts = z.infer<typeof orderCountsSchema>;

/** The most stores the Store filter is given. */
export const ORDER_STORES_MAX = 500;
/** `GET /api/v1/orders/stores` (AC-8): what the Store filter offers. */
export const orderStoresSchema = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      channel: z.enum(STORE_CHANNELS),
      status: z.enum(STORE_STATUSES),
      client: z.object({ id: z.uuid(), code: z.string(), name: z.string() }),
    }),
  ),
  /** There are more than the cap. */
  truncated: z.boolean(),
});
export type OrderStores = z.infer<typeof orderStoresSchema>;
