import {
  ORDER_STATUSES,
  ORDER_TIME_RANGES,
  type OrderStatus,
  type OrderTimeRange,
  READINESS_BLOCKERS,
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
  /** One gate the order waits for (spec 0022 AC-6). */
  reason: z.enum(READINESS_BLOCKERS).optional(),
};
/** The other tabs hold their own statuses, so a second list of them would fight the first. */
const statusFits = ({ tab, status }: { tab: string; status?: unknown }) =>
  status === undefined || tab === "all";
const atStatus = { path: ["status"], message: "Only with tab=all" };
/** An order that waits for a gate shows only under All orders. */
const reasonFits = ({ tab, reason }: { tab: string; reason?: unknown }) =>
  reason === undefined || tab === "all";
const atReason = { path: ["reason"], message: "Only with tab=all" };
/** "Only this product" needs the product (spec 0027 AC-4). */
const onlySkuFits = ({ skuId, onlySku }: { skuId?: unknown; onlySku?: unknown }) =>
  onlySku === undefined || skuId !== undefined;
const atOnlySku = { path: ["onlySku"], message: "Only with skuId" };

/** The query of `GET /api/v1/orders`, without its paging: `status` is a comma list there. */
export const orderFilterQuerySchema = z
  .object({
    ...filters,
    status: z
      .string()
      .transform((list) => list.split(","))
      .pipe(statusList)
      .optional(),
    /** Every line of the order carries the product `skuId`. */
    onlySku: z
      .literal("true")
      .transform(() => true as const)
      .optional(),
  })
  .refine(statusFits, atStatus)
  .refine(reasonFits, atReason)
  .refine(onlySkuFits, atOnlySku);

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
    onlySku: z.literal(true).optional(),
    text: z
      .string()
      .trim()
      .min(1)
      .max(ORDER_SEARCH_MAX)
      .refine((text) => !text.includes("\u0000"), "Holds a character that cannot be stored"),
    cursor: z.string().max(200).optional(),
    limit: z.number().int().min(1).max(100).default(50),
  })
  .refine(statusFits, atStatus)
  .refine(reasonFits, atReason)
  .refine(onlySkuFits, atOnlySku);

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

/** How many products the By SKU view asks for at first, and at most (spec 0027 AC-3). */
const ORDERS_BY_SKU_START = 50;
export const ORDERS_BY_SKU_MAX = 500;
/** The query of `GET /api/v1/orders/by-sku`. An id is only a filter. */
export const ordersBySkuQuerySchema = z.object({
  clientId: filters.clientId,
  storeId: filters.storeId,
  range: filters.range,
  limit: z.coerce.number().int().min(1).max(ORDERS_BY_SKU_MAX).default(ORDERS_BY_SKU_START),
});
export type OrdersBySkuQuery = z.infer<typeof ordersBySkuQuerySchema>;

const count = z.number().int().min(0);
/**
 * `GET /api/v1/orders/by-sku` (spec 0027 AC-1 to AC-3): the Ready to ship orders that hold one
 * product only, per client and product. No customer detail and no price.
 */
export const ordersBySkuSchema = z.object({
  groups: z.array(
    z.object({
      sku: z.object({
        id: z.uuid(),
        sku: z.string(),
        name: z.string(),
        imageUrl: z.string().nullable(),
      }),
      client: z.object({ id: z.uuid(), code: z.string(), name: z.string() }),
      orders: count,
      units: count,
      /** Orders of 1 unit, and of 2 or more. Together they are `orders`. */
      singleUnitOrders: count,
      multiUnitOrders: count,
    }),
  ),
  /** Orders with several products, which are in no group. */
  mixedOrders: count,
  /** There are more groups than were asked for. */
  truncated: z.boolean(),
});
export type OrdersBySku = z.infer<typeof ordersBySkuSchema>;

/** The most views one person holds, and the longest name (AC-17). */
export const SAVED_VIEWS_MAX = 20;
export const SAVED_VIEW_NAME_MAX = 40;

/**
 * What a saved view holds (AC-18): the tab, the sidebar's client (null is every client) and the
 * filters. Strict, so the words of a search can never be stored. The ids are only filters.
 */
const orderViewParamsSchema = z
  .strictObject({
    tab: z.enum(ORDER_TABS),
    clientId: z.uuid().nullable(),
    storeId: filters.storeId,
    range: filters.range,
    status: statusList.optional(),
    skuId: filters.skuId,
    onlySku: z.literal(true).optional(),
    reason: filters.reason,
  })
  .refine(statusFits, atStatus)
  .refine(reasonFits, atReason)
  .refine(onlySkuFits, atOnlySku);

/** The body of `POST /api/v1/orders/views`. The name is one line of visible text. */
export const savedViewInputSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(SAVED_VIEW_NAME_MAX)
    .regex(/^[^\p{C}\p{Zl}\p{Zp}]*$/u, "Use visible characters on one line"),
  params: orderViewParamsSchema,
});
export type SavedViewInput = z.infer<typeof savedViewInputSchema>;

/** The body of `PATCH /api/v1/orders/views/:id`: a new name, new filters or both. */
export const savedViewEditSchema = savedViewInputSchema
  .partial()
  .refine(({ name, params }) => name !== undefined || params !== undefined, "Changes nothing");
export type SavedViewEdit = z.infer<typeof savedViewEditSchema>;

/**
 * A view as it is read. A stored part that no longer parses (a status or a tab that is gone) is
 * dropped and the rest stays, for the API and for the page: a view never fails a list.
 */
const savedViewSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  params: z
    .object({
      tab: z.enum(ORDER_TABS).catch("ready"),
      clientId: z.uuid().nullable().catch(null),
      storeId: filters.storeId.catch(undefined),
      range: filters.range.catch(undefined),
      status: statusList.optional().catch(undefined),
      skuId: filters.skuId.catch(undefined),
      onlySku: z.literal(true).optional().catch(undefined),
      reason: filters.reason.catch(undefined),
    })
    .transform(({ status, reason, onlySku, ...rest }) => ({
      ...rest,
      ...(onlySku && onlySkuFits({ ...rest, onlySku }) ? { onlySku } : {}),
      ...(reason && reasonFits({ ...rest, reason }) ? { reason } : {}),
      ...(status && statusFits({ ...rest, status }) ? { status } : {}),
    })),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type SavedView = z.infer<typeof savedViewSchema>;

/** `GET /api/v1/orders/views`: the caller's own, by name. */
export const savedViewListSchema = z.object({ items: z.array(savedViewSchema) });
/** What a save and a change of one answer. */
export const savedViewResultSchema = z.object({ view: savedViewSchema });
