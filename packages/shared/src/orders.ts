import {
  ADDRESS_PROBLEMS,
  HOLD_REASONS,
  isDirectOrderSource,
  noteBodySchema,
  ORDER_NOTE_TYPES,
  ORDER_SOURCES,
  ORDER_STATUSES,
  type ORDER_TAB_STATUSES,
  READINESS_BLOCKERS,
  SKU_STATUSES,
  skuCreateInputSchema,
  STOCK_STATES,
} from "@pns/domain/browser";
import { z } from "zod";
import { STORE_CHANNELS } from "./clients";

/**
 * Text a `text` column can hold: Postgres refuses U+0000. The limits are ours, far above
 * what a channel sends, because an order that breaks one can never be imported.
 */
const text = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => !value.includes("\u0000"), "Holds a character that cannot be stored");
/** An address field may be left out, never `null`: a caller drops the empty ones. */
const addressField = text(1_000).optional();
/** In small letters, so one id is always the same text. */
const uuid = z.uuid().toLowerCase();
const LINES_MAX = 500;
const quantity = z.number().int().min(1).max(100_000);

const importOrderLineSchema = z.object({
  title: text(2_000).min(1),
  quantity,
  skuId: uuid.optional(),
  externalSku: text(500).optional(),
  externalVariantId: text(200).optional(),
});
/** Its unique index holds about 2,700 bytes, so this limit may not grow much. */
const sourceLineId = text(500).min(1);
/** A source names each line once per order. */
function refuseRepeats(
  lines: readonly { sourceLineId?: string | undefined }[],
  ctx: z.RefinementCtx,
  at: readonly string[],
) {
  const seen = new Set<string>();
  lines.forEach(({ sourceLineId: id }, i) => {
    if (id === undefined) return;
    if (seen.has(id)) {
      ctx.addIssue({
        code: "custom",
        path: [...at, i, "sourceLineId"],
        message: "Used by another line of this order",
      });
    }
    seen.add(id);
  });
}

/**
 * What every order source hands to `importOrder` (spec 0013 AC-13, AC-14). Shape only: an
 * incomplete address or an unknown product is accepted here and waits in New. Issues name
 * field paths, and callers must never log their messages next to the values.
 */
export const importOrderInputSchema = z
  .object({
    storeId: uuid,
    source: z.enum(ORDER_SOURCES),
    /** Stable per store, so a repeat is caught (`csvSourceId`, `manualSourceId`, a channel's id). */
    sourceId: text(200).min(1),
    /** The store's own order number: needed from a sales channel, refused from a direct source. */
    number: text(200).min(1).optional(),
    /** Bounded, because a date far outside breaks the column and the oldest first order. */
    placedAt: z.date().min(new Date("2000-01-01T00:00:00Z")).max(new Date("2100-01-01T00:00:00Z")),
    shipTo: z.object({
      name: addressField,
      company: addressField,
      address1: addressField,
      address2: addressField,
      city: addressField,
      region: addressField,
      postalCode: addressField,
      email: addressField,
      phone: addressField,
      country: text(60).min(2).default("US"),
    }),
    lines: z
      .array(importOrderLineSchema.extend({ sourceLineId: sourceLineId.optional() }))
      .min(1)
      .max(LINES_MAX),
    channelPaid: z.boolean().default(false),
    channelPaymentStatus: text(200).optional(),
    /** The store itself holds the order back (spec 0022 AC-16). */
    channelHold: z.boolean().default(false),
    /** The store's own time of its last change (spec 0026): what it sends later is newer. */
    channelUpdatedAt: z.date().optional(),
    servicePromise: text(500).optional(),
    tags: z.array(text(500)).max(1_000).default([]),
  })
  .superRefine((input, ctx) => {
    if (isDirectOrderSource(input.source) !== (input.number === undefined)) {
      ctx.addIssue({
        code: "custom",
        path: ["number"],
        message: "Sent by a sales channel only, which always sends it",
      });
    }
    refuseRepeats(input.lines, ctx, ["lines"]);
  });
export type ImportOrderInput = z.input<typeof importOrderInputSchema>;

/**
 * All lines a sales channel's order holds now, as its sync hands them to `changeOrderLines`
 * (spec 0028 AC-8): the lines of `importOrderInputSchema`, each with its `sourceLineId`.
 */
export const sourceLinesSchema = z
  .array(importOrderLineSchema.extend({ sourceLineId }))
  .min(1)
  .max(LINES_MAX)
  .superRefine((lines, ctx) => refuseRepeats(lines, ctx, []));
export type SourceLine = z.input<typeof sourceLinesSchema>[number];

/**
 * `POST /api/v1/orders` body (spec 0016 AC-4), the rules a manual order can never break; the
 * form checks the same ones. Strict: a store, a status, a number or a country is refused.
 * `clientId` only names a client; the service accepts it when it is in the caller's scope.
 */
export const manualOrderInputSchema = z.strictObject({
  clientId: uuid,
  shipTo: z.strictObject({
    name: addressField,
    company: addressField,
    address1: addressField,
    address2: addressField,
    city: addressField,
    region: addressField,
    postalCode: addressField,
    email: addressField,
    phone: addressField,
  }),
  lines: z
    .array(
      z
        .strictObject({
          /** A product of this client, or `description`: exactly one of the two. */
          skuId: uuid.optional(),
          /** What to ship when no product is known. The one line text rule of a product's name. */
          description: skuCreateInputSchema.shape.name.optional(),
          quantity,
        })
        .refine((line) => (line.skuId === undefined) !== (line.description === undefined), {
          message: "Name a product or describe one",
        }),
    )
    .min(1)
    .max(LINES_MAX)
    .superRefine((lines, ctx) => {
      const seen = new Set<string>();
      lines.forEach(({ skuId }, i) => {
        if (skuId === undefined) return;
        if (seen.has(skuId)) {
          ctx.addIssue({ code: "custom", path: [i, "skuId"], message: "On another line already" });
        }
        seen.add(skuId);
      });
    }),
  /** Save it also when it cannot ship yet; without it such an order is refused (AC-5). */
  allowIncomplete: z.boolean().default(false),
});
export type ManualOrderInput = z.output<typeof manualOrderInputSchema>;

/** The lists of `GET /api/v1/orders`; `ORDER_TAB_STATUSES` says what each holds (spec 0020). */
export const ORDER_TABS = [
  "ready",
  "hold",
  "shipped",
  "all",
] as const satisfies readonly (keyof typeof ORDER_TAB_STATUSES)[];
export type OrderTab = (typeof ORDER_TABS)[number];

/**
 * Who did something on an order (spec 0018 AC-18). A client reads staff as `organization`,
 * under the organization's own name; `system` has no name. Never an id.
 */
const orderActorSchema = z.object({
  kind: z.enum(["staff", "client", "organization", "system"]),
  name: z.string().nullable(),
});
export type OrderActor = z.infer<typeof orderActorSchema>;

/**
 * One order in the list, also the `order` of the create answer (spec 0016 AC-11). One shape
 * for every role: no money, and three customer details only, masked for finance by the
 * server. A field not named here never leaves (see `users.ts`).
 */
export const orderListItemSchema = z.object({
  id: z.uuid(),
  number: z.string(),
  status: z.enum(ORDER_STATUSES),
  /** What a bulk release sends as the version the person saw (spec 0023 AC-10). */
  orderVersion: z.number().int(),
  blockers: z.array(z.enum(READINESS_BLOCKERS)),
  placedAt: z.iso.datetime({ offset: true }),
  client: z.object({ id: z.uuid(), code: z.string(), name: z.string() }),
  store: z.object({ id: z.uuid(), name: z.string(), channel: z.enum(STORE_CHANNELS) }),
  shipTo: z.object({
    /** The person, or the company when there is none. */
    name: z.string().nullable(),
    city: z.string().nullable(),
    region: z.string().nullable(),
    /**
     * True when the stored address could not be decrypted; the three above are then null. An
     * API from before this field does not send it.
     */
    unreadable: z.boolean().default(false),
  }),
  lineCount: z.number().int(),
  unitCount: z.number().int(),
  firstLine: z.object({
    title: z.string(),
    quantity: z.number().int(),
    /** Null when no product is matched. */
    sku: z
      .object({
        id: z.uuid(),
        sku: z.string(),
        imageUrl: z.string().nullable(),
        weightOz: z.number().nullable(),
      })
      .nullable(),
  }),
  /** Null when a line has no product, or a product no weight. */
  weightOz: z.number().nullable(),
  /** The newest note the caller may read (spec 0018 AC-22); null when there is none. */
  latestNote: z
    .object({
      type: z.enum(ORDER_NOTE_TYPES),
      /** Of a `hold_reason` note only. */
      holdReason: z.enum(HOLD_REASONS).nullable(),
      /** One line, cut short by the server. Null without words, or when it can't be read. */
      text: z.string().nullable(),
      createdAt: z.iso.datetime(),
    })
    .nullable()
    .default(null),
  /**
   * Why and since when it is on hold (spec 0020 AC-4), and who placed the hold (spec 0023 AC-9);
   * null when it is not. Only `by` differs per role: a client reads the organization.
   */
  hold: z
    .object({ reason: z.enum(HOLD_REASONS), heldAt: z.iso.datetime(), by: orderActorSchema })
    .nullable()
    .default(null),
});

export const orderListSchema = z.object({
  items: z.array(orderListItemSchema),
  nextCursor: z.string().nullable(),
});

/** `created` is false when this request key had already made the order. */
export const orderCreateResultSchema = z.object({
  order: orderListItemSchema,
  created: z.boolean(),
});

export type OrderListItem = z.infer<typeof orderListItemSchema>;
export type OrderList = z.infer<typeof orderListSchema>;
export type OrderCreateResult = z.infer<typeof orderCreateResultSchema>;

/**
 * `POST /api/v1/orders/:id/notes` body (spec 0018 AC-5), strict. Which types the caller may
 * pick, and whether the client may see it, are the server's rules (`noteTypesFor`,
 * `resolveNoteVisibility`).
 */
export const noteCreateInputSchema = z.strictObject({
  type: z.enum(ORDER_NOTE_TYPES),
  body: noteBodySchema,
  visibleToClient: z.boolean().optional(),
});
export type NoteCreateInput = z.output<typeof noteCreateInputSchema>;

/** A note as a client reads it. It holds no sign that other notes may be hidden. */
export const orderNoteClientSchema = z.object({
  id: z.uuid(),
  type: z.enum(ORDER_NOTE_TYPES),
  /** Null for a hold without words, and when `unreadable`. */
  text: z.string().nullable(),
  /** The text is stored but can't be shown now. */
  unreadable: z.boolean(),
  /** Of a `hold_reason` note only. */
  holdReason: z.enum(HOLD_REASONS).nullable(),
  author: orderActorSchema,
  createdAt: z.iso.datetime(),
});
/** A note as staff, warehouse and finance read it. */
export const orderNoteSchema = orderNoteClientSchema.extend({ visibleToClient: z.boolean() });

const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullable() });
/** `GET /api/v1/orders/:id/notes` (AC-9), one shape per side. */
export const orderNotesClientPageSchema = page(orderNoteClientSchema);
export const orderNotesPageSchema = page(orderNoteSchema);

export type OrderNoteView = z.infer<typeof orderNoteSchema> | z.infer<typeof orderNoteClientSchema>;
export type OrderNotesPage =
  z.infer<typeof orderNotesPageSchema> | z.infer<typeof orderNotesClientPageSchema>;

/**
 * `GET /api/v1/orders/:id` (spec 0018 AC-15): one order for its drawer. One shape for every
 * role: no money. Finance gets the ship to masked by the server.
 */
export const orderDetailSchema = z.object({
  id: z.uuid(),
  number: z.string(),
  status: z.enum(ORDER_STATUSES),
  orderVersion: z.number().int(),
  source: z.enum(ORDER_SOURCES),
  placedAt: z.iso.datetime(),
  servicePromise: z.string().nullable(),
  tags: z.array(z.string()),
  client: z.object({ id: z.uuid(), code: z.string(), name: z.string() }),
  store: z.object({ id: z.uuid(), name: z.string(), channel: z.enum(STORE_CHANNELS) }),
  /** `gated`: a sales channel's order, which waits until it is paid there. */
  payment: z.object({ gated: z.boolean(), paid: z.boolean() }),
  shippingOnly: z.boolean(),
  stockState: z.enum(STOCK_STATES),
  blockers: z.array(z.enum(READINESS_BLOCKERS)),
  addressProblems: z.array(z.enum(ADDRESS_PROBLEMS)),
  hold: z
    .object({
      reason: z.enum(HOLD_REASONS),
      at: z.iso.datetime(),
      by: orderActorSchema,
      /**
       * Of an open cancellation request, the hold a decline puts back (spec 0023 AC-7). Left
       * out when there is none, and always for a client.
       */
      replaced: z.enum(HOLD_REASONS).optional(),
    })
    .nullable(),
  shipTo: z.object({
    name: z.string().nullable(),
    company: z.string().nullable(),
    address1: z.string().nullable(),
    address2: z.string().nullable(),
    city: z.string().nullable(),
    region: z.string().nullable(),
    postalCode: z.string().nullable(),
    country: z.string(),
    phone: z.string().nullable(),
    email: z.string().nullable(),
    /** The address is stored but can't be read; every field is null then. */
    unreadable: z.boolean(),
  }),
  lines: z.array(
    z.object({
      id: z.uuid(),
      lineNo: z.number().int(),
      title: z.string(),
      quantity: z.number().int(),
      externalSku: z.string().nullable(),
      /** Null when no product is matched. */
      sku: z
        .object({
          id: z.uuid(),
          sku: z.string(),
          name: z.string(),
          imageUrl: z.string().nullable(),
          status: z.enum(SKU_STATUSES),
        })
        .nullable(),
      /**
       * The line's stock (spec 0021 AC-22): what it holds, what the whole order needs of its
       * product, and what a new reservation could take now. Null for a client that is shipping
       * only and for a line with no product.
       */
      stock: z
        .object({
          reserved: z.number().int().min(0),
          needed: z.number().int().min(1),
          available: z.number().int().min(0),
        })
        .nullable(),
    }),
  ),
});
export type OrderDetail = z.infer<typeof orderDetailSchema>;

/** `GET /api/v1/orders/:id/history` (AC-16, AC-17), newest first, in the caller's words. */
export const orderHistoryPageSchema = page(
  z.object({
    id: z.uuid(),
    /** The order's version after the event: the exact order of its history. */
    version: z.number().int(),
    at: z.iso.datetime(),
    toStatus: z.enum(ORDER_STATUSES),
    actor: orderActorSchema,
    text: z.string(),
  }),
);
export type OrderHistoryPage = z.infer<typeof orderHistoryPageSchema>;

/** The `orderVersion` of the order the person saw. Another one means it changed since. */
const expectedVersion = z.number().int().min(1);

/**
 * `PUT /api/v1/orders/:id/ship-to` body (spec 0019 AC-3), strict: the whole address, so a
 * field left out is stored as none. Whether it is complete is `checkAddress`'s answer.
 */
export const orderShipToInputSchema = z.strictObject({
  expectedVersion,
  shipTo: manualOrderInputSchema.shape.shipTo,
});
export type OrderShipToInput = z.output<typeof orderShipToInputSchema>;

/** `PUT /api/v1/orders/:id/lines/:lineId/sku` body (spec 0019 AC-5), strict. */
export const orderLineSkuInputSchema = z.strictObject({ expectedVersion, skuId: uuid });
export type OrderLineSkuInput = z.output<typeof orderLineSkuInputSchema>;

/**
 * `PUT /api/v1/orders/:id/lines` body (spec 0028 AC-3), strict: every line the order is to have.
 * A line with its `id` is kept, one without names a product to add, and a line of the order that
 * is not here is taken off. A line's product never changes: that is another line.
 */
export const orderLinesInputSchema = z.strictObject({
  expectedVersion,
  lines: z
    .array(
      z
        .strictObject({
          id: uuid.optional(),
          skuId: uuid.optional(),
          /** May be left out on a line that is kept, and then stays as it is. */
          quantity: quantity.optional(),
        })
        .superRefine((line, ctx) => {
          const refuse = (field: string, message: string) =>
            ctx.addIssue({ code: "custom", path: [field], message });
          if (line.id !== undefined) {
            if (line.skuId !== undefined) refuse("skuId", "The product of a line can't change");
            return;
          }
          if (line.skuId === undefined) refuse("skuId", "A new line names its product");
          if (line.quantity === undefined) refuse("quantity", "A new line has a quantity");
        }),
    )
    .min(1)
    .max(LINES_MAX)
    .superRefine((lines, ctx) => {
      const seen = new Set<string>();
      lines.forEach(({ id }, i) => {
        if (id === undefined) return;
        if (seen.has(id)) {
          ctx.addIssue({ code: "custom", path: [i, "id"], message: "Named by another line" });
        }
        seen.add(id);
      });
    }),
});
export type OrderLinesInput = z.output<typeof orderLinesInputSchema>;
