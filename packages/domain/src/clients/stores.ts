import { z } from "zod";
import { line } from "./text";

/**
 * A client's stores (spec 0015 AC-10 and AC-11): their statuses, the commands that move
 * between them, and what adding or renaming one takes. Every sales channel shares the statuses
 * and the commands; what only one channel needs sits in its own member of the add union.
 */
export const STORE_STATUSES = ["active", "paused", "disconnected", "archived"] as const;
export type StoreStatus = (typeof STORE_STATUSES)[number];
export const STORE_CHANNELS = ["shopify", "manual"] as const;
export type StoreChannel = (typeof STORE_CHANNELS)[number];

export const STORE_COMMANDS = ["pause", "resume", "archive", "restore"] as const;
export type StoreCommand = (typeof STORE_COMMANDS)[number];

// `disconnected` to `active` is no command here: connecting a store does that (feature 23).
const MOVES: Record<StoreCommand, { from: readonly StoreStatus[]; to: StoreStatus }> = {
  pause: { from: ["active"], to: "paused" },
  resume: { from: ["paused"], to: "active" },
  archive: { from: ["active", "paused", "disconnected"], to: "archived" },
  // It must be connected again.
  restore: { from: ["archived"], to: "disconnected" },
};

/** The status `command` leads to, or null when the current status does not allow it. */
export function nextStoreStatus(command: StoreCommand, from: StoreStatus): StoreStatus | null {
  const move = MOVES[command];
  return move.from.includes(from) ? move.to : null;
}

/** The manual store is always active; every other store takes the commands. */
export const isFixedStore = (channel: StoreChannel): boolean => channel === "manual";

/** The commands a store takes now. */
export const storeCommandsFrom = (store: {
  channel: StoreChannel;
  status: StoreStatus;
}): StoreCommand[] =>
  isFixedStore(store.channel)
    ? []
    : STORE_COMMANDS.filter((command) => nextStoreStatus(command, store.status) !== null);

export const STORE_NAME_MAX = 120;
const SHOP_DOMAIN_MAX = 100;

/** A shop's address as pasted, cut down to its domain: no scheme, no path, lower case. */
export const normalizeShopDomain = (raw: string): string =>
  raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/s, "");

const shopifyStoreSchema = z.strictObject({
  channel: z.literal("shopify"),
  name: line(STORE_NAME_MAX),
  shopDomain: z
    .string()
    .transform(normalizeShopDomain)
    .pipe(
      z
        .string()
        .max(SHOP_DOMAIN_MAX)
        .regex(/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/),
    ),
});

/**
 * `POST /api/v1/clients/:id/stores` body: one member per sales channel that can be added, each
 * with its own fields. Strict: a status, a client or an org is refused.
 */
export const storeCreateInputSchema = z.discriminatedUnion("channel", [shopifyStoreSchema]);
export type StoreCreateInput = z.output<typeof storeCreateInputSchema>;

/** `PATCH /api/v1/clients/:id/stores/:storeId` body. Nothing else of a store changes. */
export const storeRenameInputSchema = z.strictObject({ name: line(STORE_NAME_MAX) });
export type StoreRenameInput = z.output<typeof storeRenameInputSchema>;
