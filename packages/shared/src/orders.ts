import { isDirectOrderSource, ORDER_SOURCES } from "@pns/domain/browser";
import { z } from "zod";

const optionalText = z.string().optional();

/**
 * What every order source hands to `importOrder` (spec 0013 AC-13, AC-14). Shape only: an
 * incomplete address or an unknown product is accepted here and waits in New. Issues name
 * field paths, and callers must never log their messages next to the values.
 */
export const importOrderInputSchema = z
  .object({
    storeId: z.uuid(),
    source: z.enum(ORDER_SOURCES),
    /** Stable per store, so a repeat is caught (`csvSourceId`, `manualSourceId`, a channel's id). */
    sourceId: z.string().min(1).max(200),
    /** The store's own order number: needed from a sales channel, refused from a direct source. */
    number: z.string().min(1).max(200).optional(),
    placedAt: z.date(),
    shipTo: z.object({
      name: optionalText,
      company: optionalText,
      address1: optionalText,
      address2: optionalText,
      city: optionalText,
      region: optionalText,
      postalCode: optionalText,
      email: optionalText,
      phone: optionalText,
      country: z.string().min(2).max(60).default("US"),
    }),
    lines: z
      .array(
        z.object({
          title: z.string().min(1),
          quantity: z.number().int().min(1).max(100_000),
          skuId: z.uuid().optional(),
          externalSku: optionalText,
          sourceLineId: z.string().min(1).optional(),
        }),
      )
      .min(1)
      .max(500),
    channelPaid: z.boolean().default(false),
    channelPaymentStatus: optionalText,
    servicePromise: optionalText,
    tags: z.array(z.string()).default([]),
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
