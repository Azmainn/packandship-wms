import { z } from "zod";

/**
 * `GET /api/v1/me/context` (spec 0008 AC-18): the clients and warehouses the caller
 * may see, for the client switcher. Only id, code and name leave: never money,
 * customer details or addresses. Any other field is dropped (see `users.ts`).
 */
export const ME_CONTEXT_MAX_CLIENTS = 500;

const contextEntrySchema = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
});

export const meContextSchema = z.object({
  /** Not archived, ordered by name then code, at most `ME_CONTEXT_MAX_CLIENTS`. */
  clients: z.array(contextEntrySchema).max(ME_CONTEXT_MAX_CLIENTS),
  /** True when more clients exist than the list holds. */
  clientsTruncated: z.boolean(),
  /** Not archived, ordered by code. */
  warehouses: z.array(contextEntrySchema),
});

export type MeContext = z.infer<typeof meContextSchema>;
