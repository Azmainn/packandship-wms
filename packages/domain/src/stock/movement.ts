import { z } from "zod";

/**
 * The stock ledger (spec 0017): its lists, limits and the pure rules of one line. The
 * database holds the same rules in its checks (`stock_movements`).
 */
export const LOCATION_TYPES = [
  "receiving",
  "sellable",
  "packing",
  "quarantine",
  "damaged",
  "staging",
] as const;

/** `opening` is a product's first count, `adjustment` a correction with a reason. */
export const STOCK_MOVEMENT_TYPES = ["opening", "adjustment"] as const;
export type StockMovementType = (typeof STOCK_MOVEMENT_TYPES)[number];

/** @public Slice 2 of spec 0017 shows them in the history. */
export const STOCK_MOVEMENT_TYPE_LABELS: Record<StockMovementType, string> = {
  opening: "Opening stock",
  adjustment: "Correction",
};

/**
 * What each kind refuses, beyond a client or a product that is missing. Every kind must
 * have an entry: a reversal such as a void decides for itself whether an archived client's
 * stock may still come back.
 */
export const STOCK_KIND_RULES = {
  opening: { archivedClient: true, shippingOnlyClient: true, archivedSku: true },
  adjustment: { archivedClient: true, shippingOnlyClient: true, archivedSku: true },
} as const satisfies Record<
  StockMovementType,
  { archivedClient: boolean; shippingOnlyClient: boolean; archivedSku: boolean }
>;

/**
 * What a `scan_id` may start with. `request` is a key a browser sent. A key the system
 * makes itself gets its own prefix, so the two can never be equal. Small letters only: the
 * check `stock_movements_scan_id_check` refuses a digit or an underscore before the colon.
 * @public A later feature adds its prefix here (features 31, 34 and 46).
 */
export const STOCK_SCAN_PREFIXES = ["request"] as const;

export const STOCK_DIRECTIONS = ["add", "remove"] as const;
export type StockDirection = (typeof STOCK_DIRECTIONS)[number];

/** Why a correction was made (owner, 25 Dec 2026). */
export const STOCK_REASON_CODES = [
  "entry_mistake",
  "count_correction",
  "received",
  "damaged",
  "lost",
  "found",
  "returned_to_client",
  "other",
] as const;
export type StockReason = (typeof STOCK_REASON_CODES)[number];

export const STOCK_REASON_LABELS: Record<StockReason, string> = {
  entry_mistake: "Entry mistake",
  count_correction: "Count correction",
  received: "Stock received",
  damaged: "Damaged",
  lost: "Lost",
  found: "Found",
  returned_to_client: "Returned to client",
  other: "Other",
};

/** The directions a reason makes sense in. */
export const STOCK_REASON_DIRECTIONS: Record<StockReason, readonly StockDirection[]> = {
  entry_mistake: STOCK_DIRECTIONS,
  count_correction: STOCK_DIRECTIONS,
  received: ["add"],
  damaged: ["remove"],
  lost: ["remove"],
  found: ["add"],
  returned_to_client: ["remove"],
  other: STOCK_DIRECTIONS,
};

export const STOCK_QUANTITY_MAX = 1_000_000;
export const STOCK_LINES_MAX = 200;
export const STOCK_NOTE_MAX = 500;
export const STOCK_SCAN_ID_MAX = 200;

/** An id in small letters, so one sent in capitals equals its row. */
export const stockId = z.uuid().transform((id) => id.toLowerCase());

export const stockQuantity = z.number().int().min(1).max(STOCK_QUANTITY_MAX);

/** Trimmed; visible characters and line breaks only. An empty one is no note. */
export const stockNote = z
  .string()
  .trim()
  .max(STOCK_NOTE_MAX)
  .regex(/^(?:[^\p{C}\p{Zl}\p{Zp}]|\r?\n)*$/u, "Use visible characters")
  .transform((note) => note || undefined)
  .optional();

/** The rules every correction keeps, whoever sends it. */
export function checkCorrection(
  value: { reason: StockReason; direction: StockDirection; note?: string | undefined },
  ctx: z.RefinementCtx,
  /** What the caller calls the two fields. */
  names: { direction: string; note: string },
) {
  if (!STOCK_REASON_DIRECTIONS[value.reason].includes(value.direction)) {
    ctx.addIssue({
      code: "custom",
      message: "This reason does not allow this direction",
      path: [names.direction],
    });
  }
  if (value.reason === "other" && value.note === undefined) {
    ctx.addIssue({ code: "custom", message: "Say why in a note", path: [names.note] });
  }
}

const postLine = z
  .strictObject({
    skuId: stockId,
    type: z.enum(STOCK_MOVEMENT_TYPES),
    fromLocationId: stockId.optional(),
    toLocationId: stockId.optional(),
    quantity: stockQuantity,
    reasonCode: z.enum(STOCK_REASON_CODES).optional(),
    note: stockNote,
  })
  .superRefine((line, ctx) => {
    const refuse = (path: string, message: string) =>
      ctx.addIssue({ code: "custom", message, path: [path] });
    if (line.type === "opening") {
      if (line.fromLocationId) refuse("fromLocationId", "Opening stock comes from nowhere");
      if (!line.toLocationId) refuse("toLocationId", "Opening stock needs a location");
      if (line.reasonCode) refuse("reasonCode", "Opening stock has no reason");
      return;
    }
    if (!line.fromLocationId === !line.toLocationId) {
      refuse("toLocationId", "A correction has exactly one location");
      return;
    }
    if (!line.reasonCode) {
      refuse("reasonCode", "A correction needs a reason");
      return;
    }
    const direction = line.toLocationId ? "add" : "remove";
    checkCorrection({ reason: line.reasonCode, direction, note: line.note }, ctx, {
      direction: line.toLocationId ? "toLocationId" : "fromLocationId",
      note: "note",
    });
  });

/** What `postStock` takes. One product may be on several lines. */
export const stockPostSchema = z.strictObject({
  clientId: stockId,
  scanId: z
    .string()
    .max(STOCK_SCAN_ID_MAX)
    .refine(
      (id) => STOCK_SCAN_PREFIXES.some((p) => id.startsWith(`${p}:`) && id.length > p.length + 1),
      "Unknown prefix",
    ),
  lines: z.array(postLine).min(1).max(STOCK_LINES_MAX),
});
export type StockPostInput = z.input<typeof stockPostSchema>;
export type StockPostLine = z.output<typeof postLine>;
