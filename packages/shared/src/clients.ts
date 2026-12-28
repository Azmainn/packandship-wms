import { CLIENT_STATUSES, STORE_CHANNELS, STORE_STATUSES } from "@pns/domain/browser";
import { z } from "zod";

/**
 * Client API shapes (specs 0009 and 0015, API surface): the list, and one client, which
 * every write answers with too. One shape for every role: no money, no customer details.
 * A field not named here never leaves (see `users.ts`). The database's CHECK constraints
 * are built from the same lists.
 */
export { CLIENT_STATUSES, STORE_CHANNELS, STORE_STATUSES };
/** The most stores one client can have, archived ones too. Returned oldest first. */
export const CLIENT_STORES_MAX = 100;

const clientSummarySchema = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  status: z.enum(CLIENT_STATUSES),
  warehouse: z.object({ id: z.uuid(), code: z.string(), name: z.string() }),
  createdAt: z.iso.datetime({ offset: true }),
});

export const clientStoreSchema = z.object({
  id: z.uuid(),
  channel: z.enum(STORE_CHANNELS),
  name: z.string(),
  status: z.enum(STORE_STATUSES),
  /** Null for a store with no shop domain (the manual store). */
  shopDomain: z.string().nullable(),
  /** Null until the first sync. */
  lastSyncedAt: z.iso.datetime({ offset: true }).nullable(),
});

/** Shown as stored; what may be stored is the domain's rule (`clients/edit.ts`). */
const returnAddressSchema = z.object({
  name: z.string(),
  company: z.string().optional(),
  address1: z.string(),
  address2: z.string().optional(),
  city: z.string(),
  region: z.string(),
  postalCode: z.string(),
  country: z.literal("US"),
  phone: z.string().optional(),
});

export const clientDetailSchema = clientSummarySchema.extend({
  /** True: orders skip the stock reservation. */
  shippingOnly: z.boolean(),
  /** Null: returns come back to the warehouse. */
  returnAddress: returnAddressSchema.nullable(),
  updatedAt: z.iso.datetime({ offset: true }),
  /** Invited and active users of this client; null when the caller does not see all clients. */
  userCount: z.number().int().min(0).nullable(),
  /** People with an open invite that names this client; null as `userCount` is. */
  invitedCount: z.number().int().min(0).nullable(),
  stores: z.array(clientStoreSchema).max(CLIENT_STORES_MAX),
  /** True when the client has more stores than `stores` holds. */
  storesTruncated: z.boolean(),
});

/** The `details` of `409 CLIENT_ADDRESS_CHANGED`: the address as it is now. */
export const clientAddressChangedSchema = z.object({
  returnAddress: returnAddressSchema.nullable(),
});

/** The `details` of `409 SHOP_DOMAIN_TAKEN`: whether the store that holds it is this client's. */
export const shopDomainTakenSchema = z.object({ sameClient: z.boolean() });

export const clientListSchema = z.object({
  items: z.array(clientSummarySchema),
  nextCursor: z.string().nullable(),
});

export type ClientSummary = z.infer<typeof clientSummarySchema>;
export type ClientDetail = z.infer<typeof clientDetailSchema>;
export type ClientList = z.infer<typeof clientListSchema>;
