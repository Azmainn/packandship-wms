import { isDirectOrderSource, ORDER_SOURCES } from "@pns/domain/browser";
import { z } from "zod";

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
      .array(
        z.object({
          title: text(2_000).min(1),
          quantity: z.number().int().min(1).max(100_000),
          skuId: uuid.optional(),
          externalSku: text(500).optional(),
          /** Its unique index holds about 2,700 bytes, so this limit may not grow much. */
          sourceLineId: text(500).min(1).optional(),
        }),
      )
      .min(1)
      .max(500),
    channelPaid: z.boolean().default(false),
    channelPaymentStatus: text(200).optional(),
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
    const seen = new Set<string>();
    input.lines.forEach(({ sourceLineId }, i) => {
      if (sourceLineId === undefined) return;
      if (seen.has(sourceLineId)) {
        ctx.addIssue({
          code: "custom",
          path: ["lines", i, "sourceLineId"],
          message: "Used by another line of this order",
        });
      }
      seen.add(sourceLineId);
    });
  });
export type ImportOrderInput = z.input<typeof importOrderInputSchema>;
