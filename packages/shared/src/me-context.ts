import { z } from "zod";

/**
 * `GET /api/v1/me/context` (spec 0008 AC-18): the clients and warehouses the caller
 * may see, for the client switcher. Only id, code and name leave: never money,
 * customer details or addresses. Strict, so an extra field fails on both sides.
 */
export const ME_CONTEXT_MAX_CLIENTS = 500;

const contextEntrySchema = z.strictObject({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
});

export const meContextClientSchema = contextEntrySchema;
export const meContextWarehouseSchema = contextEntrySchema;

export const meContextSchema = z.strictObject({
  /** Not archived, ordered by name then code, at most `ME_CONTEXT_MAX_CLIENTS`. */
  clients: z.array(meContextClientSchema).max(ME_CONTEXT_MAX_CLIENTS),
  /** True when more clients exist than the list holds. */
  clientsTruncated: z.boolean(),
  /** Not archived, ordered by code. */
  warehouses: z.array(meContextWarehouseSchema),
});

export type MeContextClient = z.infer<typeof meContextClientSchema>;
export type MeContextWarehouse = z.infer<typeof meContextWarehouseSchema>;
export type MeContext = z.infer<typeof meContextSchema>;
