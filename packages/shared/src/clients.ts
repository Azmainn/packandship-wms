import { z } from "zod";

/**
 * Client API shapes (spec 0009, API surface): `GET /api/v1/clients`,
 * `GET /api/v1/clients/:id` and the `201` of `POST /api/v1/clients`. One shape for
 * every role: no money, no customer details. Strict, so an extra field fails on
 * both sides. The status and channel lists match `CLIENT_STATUSES`,
 * `STORE_STATUSES` and `STORE_CHANNELS` in `@pns/db` (a test in the API pins it).
 */
export const CLIENT_STATUS_VALUES = ["onboarding", "active", "paused", "archived"] as const;
export const STORE_STATUS_VALUES = ["active", "paused", "disconnected", "archived"] as const;
export const STORE_CHANNEL_VALUES = ["shopify", "manual"] as const;
/** Stores returned with one client, oldest first. */
export const CLIENT_STORES_MAX = 100;

export const clientSummarySchema = z.strictObject({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  status: z.enum(CLIENT_STATUS_VALUES),
  warehouse: z.strictObject({ id: z.uuid(), code: z.string(), name: z.string() }),
  createdAt: z.iso.datetime({ offset: true }),
});

export const clientStoreSchema = z.strictObject({
  id: z.uuid(),
  channel: z.enum(STORE_CHANNEL_VALUES),
  name: z.string(),
  status: z.enum(STORE_STATUS_VALUES),
});

export const clientDetailSchema = clientSummarySchema.extend({
  stores: z.array(clientStoreSchema).max(CLIENT_STORES_MAX),
  /** True when the client has more stores than `stores` holds. */
  storesTruncated: z.boolean(),
});

export const clientListSchema = z.strictObject({
  items: z.array(clientSummarySchema),
  nextCursor: z.string().nullable(),
});

export type ClientSummary = z.infer<typeof clientSummarySchema>;
export type ClientStore = z.infer<typeof clientStoreSchema>;
export type ClientDetail = z.infer<typeof clientDetailSchema>;
export type ClientList = z.infer<typeof clientListSchema>;
