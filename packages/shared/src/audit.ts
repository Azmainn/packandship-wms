import { z } from "zod";
import {
  ACTIONS,
  CLIENT_STATUSES,
  HOLD_REASONS,
  ORDER_NOTE_TYPES,
  ORDER_SOURCES,
  ORDER_STATUSES,
  ROLES,
  STOCK_DIRECTIONS,
  STOCK_LINES_MAX,
  STOCK_QUANTITY_MAX,
  STOCK_REASON_CODES,
  STORE_CHANNELS,
  STORE_STATUSES,
  type Action,
} from "@pns/domain";
import { EXCEPTION_KINDS } from "./channels";
import { IMPORT_ROWS_MAX } from "./imports";

/**
 * Every audit action and the only detail keys it may carry (spec 0006 AC-3). Details
 * hold ids, enums, counts and booleans, never customer or personal data: no email,
 * name, address, phone, IP address, token or request body. A new action goes here.
 */
const none = z.strictObject({});
const role = z.enum(ROLES);
const COUNT_MAX = 10_000;
const count = z.number().int().min(0).max(COUNT_MAX);
/** As long as a count may say, so a list never refuses what its count allows. */
const ids = z.array(z.uuid()).max(COUNT_MAX);

/**
 * `METHOD /api/...` with path parameters as `:name`, never the URL's own ids, or
 * `METHOD (unknown)` when no route matched.
 */
const routePattern = z
  .string()
  .max(200)
  .regex(
    /^(GET|HEAD|OPTIONS|POST|PUT|PATCH|DELETE) (\/api(\/[a-z][a-z0-9_-]*|\/:[a-zA-Z]+)*|\(unknown\))$/,
  )
  // No ids: a run of 8 hex characters is a UUID (or part of one), not a route segment.
  .refine((r) => !/[0-9a-f]{8}/.test(r), "route holds an id");

export const auditActions = {
  "invite.created": {
    targetType: "invite",
    details: z.strictObject({ role, clientCount: count, warehouseCount: count }),
  },
  "client.created": { targetType: "client", details: none },
  // Spec 0015 AC-18: `shippingOnly` holds the new mode, only when the edit changed it.
  "client.updated": {
    targetType: "client",
    details: z.strictObject({ shippingOnly: z.boolean().optional() }),
  },
  "client.status_changed": {
    targetType: "client",
    details: z.strictObject({ from: z.enum(CLIENT_STATUSES), to: z.enum(CLIENT_STATUSES) }),
  },
  // Spec 0015 AC-18: a store by its id and channel, never its name or shop domain.
  "store.created": {
    targetType: "store",
    details: z.strictObject({ channel: z.enum(STORE_CHANNELS) }),
  },
  "store.updated": { targetType: "store", details: none },
  "store.status_changed": {
    targetType: "store",
    details: z.strictObject({ from: z.enum(STORE_STATUSES), to: z.enum(STORE_STATUSES) }),
  },
  // Spec 0022: what happens to a store's connection, never a key, a token or the shop.
  "store.keys_saved": { targetType: "store", details: none },
  "store.tokens_wiped": { targetType: "store", details: none },
  "store.products_requested": { targetType: "store", details: none },
  "store.products_read": {
    targetType: "store",
    details: z.strictObject({
      seen: z.number().int().min(0),
      added: z.number().int().min(0),
      unmatched: z.number().int().min(0),
    }),
  },
  // `resumed`: it goes on where an earlier one of the same day failed.
  "store.backfill_requested": {
    targetType: "store",
    details: z.strictObject({ resumed: z.boolean() }),
  },
  // The counts of this run. Each new order has its own `order.imported` row.
  "store.backfill_done": {
    targetType: "store",
    details: z.strictObject({
      seen: z.number().int().min(0),
      created: z.number().int().min(0),
      alreadyThere: z.number().int().min(0),
      skipped: z.number().int().min(0),
      unreadable: z.number().int().min(0),
    }),
  },
  // Spec 0026 AC-13: a person pressed "Sync orders". The regular look writes none.
  "store.sync_requested": { targetType: "store", details: none },
  // Spec 0026 AC-15: a person marked it as done. What resolves by itself writes none.
  "exception.resolved": {
    targetType: "exception",
    details: z.strictObject({ kind: z.enum(EXCEPTION_KINDS), storeId: z.uuid() }),
  },
  // A variant of a store and the client's product it stands for.
  "sku_mapping.matched": {
    targetType: "sku_mapping",
    details: z.strictObject({ storeId: z.uuid(), skuId: z.uuid() }),
  },
  "sku_mapping.unmatched": {
    targetType: "sku_mapping",
    details: z.strictObject({ storeId: z.uuid(), skuId: z.uuid() }),
  },
  // Spec 0013 AC-20: a new order, from any source. Automatic moves are in order_events only.
  "order.imported": {
    targetType: "order",
    details: z.strictObject({ source: z.enum(ORDER_SOURCES) }),
  },
  // Spec 0025: a file of orders was read. Never a cell, a column name or the file's name.
  "import.created": {
    targetType: "import",
    details: z.strictObject({ rowCount: z.number().int().min(0).max(IMPORT_ROWS_MAX) }),
  },
  "import.mapping_changed": { targetType: "import", details: none },
  // Who started it, also again after it failed. The job itself runs as the system.
  "import.started": {
    targetType: "import",
    details: z.strictObject({ rowCount: z.number().int().min(0).max(IMPORT_ROWS_MAX) }),
  },
  "import.purged": { targetType: "import", details: none },
  // Also when a cancellation request takes the place of another reason.
  "order.held": {
    targetType: "order",
    details: z.strictObject({ reason: z.enum(HOLD_REASONS) }),
  },
  "order.released": {
    targetType: "order",
    details: z.strictObject({ toStatus: z.enum(ORDER_STATUSES) }),
  },
  "order.cancelled": {
    targetType: "order",
    details: z.strictObject({ fromStatus: z.enum(ORDER_STATUSES) }),
  },
  // Spec 0018 AC-5: a note written by hand, never its text. The note of a hold, a cancel or a
  // release has no row of its own: the command's row is the record.
  "order.note_added": {
    targetType: "order",
    details: z.strictObject({ type: z.enum(ORDER_NOTE_TYPES), visibleToClient: z.boolean() }),
  },
  // Spec 0019 AC-10: an incomplete order was completed. Never a field of the address or a title.
  "order.address_replaced": { targetType: "order", details: none },
  // Spec 0028 AC-5: an address was edited; `changedFields` names its fields. Since then no new
  // row says `order.address_replaced`.
  "order.address_changed": { targetType: "order", details: none },
  // How many lines were added, taken off and given another quantity. Never a title or an amount.
  "order.lines_changed": {
    targetType: "order",
    details: z.strictObject({ added: count, removed: count, quantityChanged: count }),
  },
  "order.line_matched": {
    targetType: "order",
    details: z.strictObject({ lineId: z.uuid(), skuId: z.uuid() }),
  },
  "sku.created": { targetType: "sku", details: z.strictObject({ barcodeCount: count }) },
  "sku.updated": {
    targetType: "sku",
    details: z.strictObject({ barcodesAdded: count, barcodesRemoved: count }),
  },
  // Spec 0017 AC-16: one row per post. Never a product code, a name or the note.
  "stock.opening_posted": {
    targetType: "client",
    details: z.strictObject({
      lineCount: z.number().int().min(1).max(STOCK_LINES_MAX),
      unitCount: z
        .number()
        .int()
        .min(1)
        .max(STOCK_LINES_MAX * STOCK_QUANTITY_MAX),
    }),
  },
  "stock.adjusted": {
    targetType: "sku",
    details: z.strictObject({
      reason: z.enum(STOCK_REASON_CODES),
      direction: z.enum(STOCK_DIRECTIONS),
      quantity: z.number().int().min(1).max(STOCK_QUANTITY_MAX),
    }),
  },
  "invite.resent": { targetType: "invite", details: none },
  "invite.revoked": { targetType: "invite", details: none },
  "invite.accepted": { targetType: "user", details: z.strictObject({ role }) },
  // Spec 0010: another client's open invite stopped this one. The target is the invited
  // person and `clientId` the client that tried; one row per client the invite named.
  "invite.blocked": { targetType: "user", details: z.strictObject({ role }) },
  // Spec 0024 AC-9. The counts are of the access after the change; the ones before are left
  // out when an accepted invite grants the first access. Which clients and warehouses came and
  // went, by id only (Ayaz, 28 Dec 2026); older rows have none.
  "user.scopes_changed": {
    targetType: "user",
    details: z.strictObject({
      clientCount: count,
      warehouseCount: count,
      clientCountBefore: count.optional(),
      warehouseCountBefore: count.optional(),
      clientsAdded: ids.optional(),
      clientsRemoved: ids.optional(),
      warehousesAdded: ids.optional(),
      warehousesRemoved: ids.optional(),
    }),
  },
  "user.role_changed": { targetType: "user", details: z.strictObject({ from: role, to: role }) },
  "user.deactivated": { targetType: "user", details: none },
  "user.reactivated": { targetType: "user", details: none },
  "user.two_factor_reset": { targetType: "user", details: none },
  "user.two_factor_enabled": { targetType: "user", details: none },
  "user.two_factor_disabled": { targetType: "user", details: none },
  "user.backup_codes_regenerated": { targetType: "user", details: none },
  "user.password_changed": { targetType: "user", details: none },
  "user.password_reset": { targetType: "user", details: none },
  "auth.sign_in": { targetType: "user", details: none },
  "auth.sign_in_failed": {
    targetType: "user",
    details: z.strictObject({ reason: z.enum(["password", "code"]), locked: z.boolean() }),
  },
  "authz.denied": {
    targetType: null,
    details: z.strictObject({
      action: z.enum(ACTIONS as [Action, ...Action[]]),
      route: routePattern,
    }),
  },
} as const satisfies Record<string, { targetType: string | null; details: z.ZodObject }>;

export type AuditAction = keyof typeof auditActions;
export type AuditDetails<A extends AuditAction> = z.infer<(typeof auditActions)[A]["details"]>;

export const isAuditAction = (value: unknown): value is AuditAction =>
  typeof value === "string" && Object.hasOwn(auditActions, value);

export const AUDIT_ACTOR_KINDS = ["user", "system"] as const;

/** `GET /api/v1/audit` (spec 0006 AC-6). Each action's own details were checked on write. */
export const auditListSchema = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      occurredAt: z.iso.datetime(),
      actorKind: z.enum(AUDIT_ACTOR_KINDS),
      actorUserId: z.uuid().nullable(),
      clientId: z.uuid().nullable(),
      action: z.enum(Object.keys(auditActions) as [AuditAction, ...AuditAction[]]),
      targetType: z.string().nullable(),
      targetId: z.uuid().nullable(),
      changedFields: z.array(z.string()),
      details: z.record(z.string(), z.unknown()),
    }),
  ),
  nextCursor: z.string().nullable(),
});
export type AuditList = z.infer<typeof auditListSchema>;
