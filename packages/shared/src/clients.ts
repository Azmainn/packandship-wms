import { z } from "zod";

/**
 * Client API shapes (spec 0009, API surface): `GET /api/v1/clients`,
 * `GET /api/v1/clients/:id` and the `201` of `POST /api/v1/clients`. One shape for
 * every role: no money, no customer details. A field not named
 * here never leaves (see `users.ts`). The database's CHECK constraints are built from the same lists.
 */
export const CLIENT_STATUSES = ["onboarding", "active", "paused", "archived"] as const;
export const STORE_STATUSES = ["active", "paused", "disconnected", "archived"] as const;
export const STORE_CHANNELS = ["shopify", "manual"] as const;
/** Stores returned with one client, oldest first. */
export const CLIENT_STORES_MAX = 100;

const clientSummarySchema = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  status: z.enum(CLIENT_STATUSES),
  warehouse: z.object({ id: z.uuid(), code: z.string(), name: z.string() }),
  createdAt: z.iso.datetime({ offset: true }),
});

const clientStoreSchema = z.object({
  id: z.uuid(),
  channel: z.enum(STORE_CHANNELS),
  name: z.string(),
  status: z.enum(STORE_STATUSES),
});

export const clientDetailSchema = clientSummarySchema.extend({
  stores: z.array(clientStoreSchema).max(CLIENT_STORES_MAX),
  /** True when the client has more stores than `stores` holds. */
  storesTruncated: z.boolean(),
});

export const clientListSchema = z.object({
  items: z.array(clientSummarySchema),
  nextCursor: z.string().nullable(),
});

export type ClientSummary = z.infer<typeof clientSummarySchema>;
export type ClientDetail = z.infer<typeof clientDetailSchema>;
export type ClientList = z.infer<typeof clientListSchema>;
