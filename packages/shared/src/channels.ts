import { SKU_STATUSES } from "@pns/domain/browser";
import { z } from "zod";

/** A run that reads a store (spec 0022): old orders, the regular look, one by hand, products. */
export const SYNC_RUN_KINDS = ["backfill", "poll", "manual", "products"] as const;
export type SyncRunKind = (typeof SYNC_RUN_KINDS)[number];

export const SYNC_RUN_STATUSES = ["running", "done", "failed"] as const;

/** A message of a store in our inbox (spec 0026). `failed` is tried again, `dead` is not. */
export const WEBHOOK_STATUSES = ["received", "done", "skipped", "failed", "dead"] as const;
export type WebhookStatus = (typeof WEBHOOK_STATUSES)[number];

/** What needs a person's look (spec 0022; the screen comes with spec 0026). */
export const EXCEPTION_KINDS = [
  "store_sync_failed",
  "store_disconnected",
  "order_unreadable",
  "webhook_dead",
  "items_changed_in_store",
] as const;
export type ExceptionKind = (typeof EXCEPTION_KINDS)[number];

// The connection and the product matching of a store (spec 0022). The web imports this one file
// (`@pns/shared/channels`).

/** A key as Shopify shows it: one word of plain characters. */
const appKey = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .regex(/^[\x21-\x7e]+$/, "Use the key as it is shown, without spaces");

/** `PUT /api/v1/clients/:id/stores/:storeId/connection` body, strict (AC-8). */
export const storeKeysInputSchema = z.strictObject({
  appClientId: appKey,
  appClientSecret: appKey,
});
export type StoreKeysInput = z.infer<typeof storeKeysInputSchema>;
/** Where the store's owner approves the app. */
export const storeKeysResultSchema = z.object({ authorizeUrl: z.url() });

/** `GET .../connection` (AC-8, AC-9). Never a secret or a token. */
export const storeConnectionSchema = z.object({
  connected: z.boolean(),
  connectedAt: z.iso.datetime().nullable(),
  /** The access the store's owner gave, as the channel names it. */
  grantedScopes: z.array(z.string()),
  /** What we need and was not given, at the last approval. */
  missingScopes: z.array(z.string()),
  /** Null until the keys were saved once. */
  appClientId: z.string().nullable(),
  /** Why it is not connected, when something went wrong. */
  lastErrorCode: z.string().nullable(),
});
export type StoreConnection = z.infer<typeof storeConnectionSchema>;

/** `POST .../backfill` body, strict (AC-14): the first day, on the warehouse's clock. */
export const backfillInputSchema = z.strictObject({
  // A year that a `date` column holds.
  from: z.iso.date().refine((day) => day >= "2000-01-01", "Too long ago"),
});
export type BackfillInput = z.infer<typeof backfillInputSchema>;

const runCount = z.number().int().min(0);
/** One reading of a store, with its counts (AC-14). `seen` is the sum of the others. */
export const syncRunSchema = z.object({
  id: z.uuid(),
  kind: z.enum(SYNC_RUN_KINDS),
  status: z.enum(SYNC_RUN_STATUSES),
  /** Of a backfill only. */
  from: z.iso.date().nullable(),
  seen: runCount,
  created: runCount,
  alreadyThere: runCount,
  skipped: runCount,
  refused: runCount,
  unreadable: runCount,
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  /** Why it failed. */
  errorCode: z.string().nullable(),
});
export type SyncRun = z.infer<typeof syncRunSchema>;

/** `GET .../sync-runs` (AC-14), newest first. */
export const syncRunsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(10),
});
export const syncRunsSchema = z.object({ items: z.array(syncRunSchema) });

/** `GET .../mappings` (AC-13): `unmatched` holds the variants without a product. */
export const storeMappingsQuerySchema = z.object({
  state: z.enum(["unmatched", "all"]).default("unmatched"),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const storeMappingSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  /** The store's own product code; null when the store has none. */
  externalSku: z.string().nullable(),
  imageUrl: z.string().nullable(),
  /** The open orders with a line that waits for this variant's product. */
  neededByOrders: z.number().int().min(0),
  /** Null: not matched yet. */
  product: z
    .object({
      id: z.uuid(),
      sku: z.string(),
      name: z.string(),
      status: z.enum(SKU_STATUSES),
    })
    .nullable(),
  /** Whether a person matched it; false for a match by its code. */
  matchedByHand: z.boolean(),
});
export type StoreMapping = z.infer<typeof storeMappingSchema>;

export const storeMappingsSchema = z.object({
  items: z.array(storeMappingSchema),
  nextCursor: z.string().nullable(),
  /** The last time the store's products were read; null when they never were. */
  lastRead: z
    .object({
      status: z.enum(SYNC_RUN_STATUSES),
      startedAt: z.iso.datetime(),
      finishedAt: z.iso.datetime().nullable(),
      seen: z.number().int().min(0),
      errorCode: z.string().nullable(),
    })
    .nullable(),
});

/** `PUT .../mappings/:mappingId` body, strict: a product, or null to take it off. */
export const storeMappingInputSchema = z.strictObject({ skuId: z.uuid().nullable() });
