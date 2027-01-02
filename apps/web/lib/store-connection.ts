import {
  type StoreConnection,
  type StoreKeysInput,
  storeKeysInputSchema,
  type StoreMapping,
  type storeMappingsSchema,
} from "@pns/shared/channels";
import type { z } from "zod";
import { ApiFailure, messageOf } from "./api";
import type { Store } from "./client-stores";
import { issuePaths } from "./clients";

/**
 * The pure parts of a store's connection to Shopify and of its product matching, both in the
 * client drawer (spec 0022 AC-8 to AC-13).
 */

/** What the drawer offers for one store: connecting and old orders for admins, matching for whoever may. */
export type ChannelAction = "connect" | "products" | "orders" | "disconnect";
export function channelActions(
  store: Pick<Store, "channel" | "status">,
  may: { connect: boolean; match: boolean },
): ChannelAction[] {
  if (store.channel === "manual" || store.status === "archived") return [];
  if (store.status === "disconnected") return may.connect ? ["connect"] : [];
  return [
    ...(may.match ? ["products" as const] : []),
    ...(may.connect ? (["orders", "disconnect"] as const) : []),
  ];
}

/** The address the shop's app must send its owner back to, exactly as the API gives it. */
export const returnAddressOf = (origin: string): string =>
  `${origin}/api/v1/channels/shopify/callback`;

/** The two keys of the shop's app, as typed. */
export interface KeysDraft {
  appClientId: string;
  appClientSecret: string;
}
export const NO_KEYS: KeysDraft = { appClientId: "", appClientSecret: "" };
export type KeysErrors = Partial<Record<keyof KeysDraft | "form", string>>;

const KEY_ERROR = "Copy the key as Shopify shows it, without spaces.";
const keyErrors = (paths: readonly string[]): KeysErrors => ({
  ...(paths.includes("appClientId") ? { appClientId: KEY_ERROR } : {}),
  ...(paths.includes("appClientSecret") ? { appClientSecret: KEY_ERROR } : {}),
});
/** The body that saves the keys, or what to fix first: the API's own rule. */
export function readKeys(
  draft: KeysDraft,
): { ok: true; body: StoreKeysInput } | { ok: false; errors: KeysErrors } {
  const parsed = storeKeysInputSchema.safeParse(draft);
  return parsed.success
    ? { ok: true, body: parsed.data }
    : { ok: false, errors: keyErrors(parsed.error.issues.map((i) => i.path.join("."))) };
}
/** A refused save under the field it names; anything else shows on the form. */
export function keysErrors(error: unknown): KeysErrors {
  if (error instanceof ApiFailure && error.code === "VALIDATION_FAILED") {
    const errors = keyErrors(issuePaths(error));
    if (errors.appClientId || errors.appClientSecret) return errors;
  }
  return { form: messageOf(error) };
}

/** True when an address is a page of this very shop: we send an admin nowhere else. */
export function isShopPage(address: string, shopDomain: string | null): boolean {
  if (shopDomain === null || !URL.canParse(address)) return false;
  const url = new URL(address);
  return url.protocol === "https:" && url.host === shopDomain;
}

const ACCESS_LABELS: Record<string, string> = { read_orders: "Orders", read_products: "Products" };

export const BLOCKED =
  "Shopify blocked our server. Check the list of allowed IP addresses of the app in Shopify.";

/** Why the return from Shopify was refused (AC-9), for the reason in the page's address. */
export const CONNECT_PARAM = "connect";
export function returnProblem(reason: string): string {
  switch (reason) {
    case "STATE_EXPIRED":
      return "The approval took longer than 10 minutes. Connect the store again.";
    case "SHOP_MISMATCH":
      return "The approval was for another shop. Connect the store again.";
    case "STORE_CHANGED":
      return "The store changed during the approval. Check it, then connect it again.";
    default:
      return "This approval was used before, or was not made for you. Connect the store again if it is not connected.";
  }
}

/** Why a store is not connected, and what to do; null when nothing went wrong. */
export function connectionProblem(
  connection: Pick<StoreConnection, "connected" | "lastErrorCode" | "missingScopes">,
): string | null {
  if (connection.connected || connection.lastErrorCode === null) return null;
  switch (connection.lastErrorCode) {
    case "SCOPES_MISSING": {
      const missing = connection.missingScopes.map((scope) => ACCESS_LABELS[scope] ?? scope);
      return `Access is missing: ${missing.join(" and ")}. Add it to the app in Shopify, then connect again.`;
    }
    case "CODE_REFUSED":
      return "Shopify refused the keys of the app. Check them, then connect again.";
    case "TOKEN_REFUSED":
      return "Shopify no longer accepts our access. Connect this store again.";
    case "BLOCKED":
      return `${BLOCKED} Then connect again.`;
    case "UNAVAILABLE":
      return "Shopify did not answer. Connect again in a few minutes.";
    default:
      return "Shopify's answer could not be read. Connect again.";
  }
}

export type MappingState = "unmatched" | "all";
export type MappingsPage = z.infer<typeof storeMappingsSchema>;

export const channelPath = (clientId: string, storeId: string) =>
  `/api/v1/clients/${clientId}/stores/${storeId}`;
export const connectionUrl = (clientId: string, storeId: string) =>
  `${channelPath(clientId, storeId)}/connection`;
/** One mapping, or with `refresh` the reading of the store's products. */
export const mappingUrl = (clientId: string, storeId: string, rest: string) =>
  `${channelPath(clientId, storeId)}/mappings/${rest}`;
export function mappingsUrl(
  clientId: string,
  storeId: string,
  state: MappingState,
  cursor: string | null,
): string {
  const query = new URLSearchParams({ state, ...(cursor === null ? {} : { cursor }) });
  return `${channelPath(clientId, storeId)}/mappings?${query.toString()}`;
}

export const channelKeys = {
  connection: (storeId: string) => ["store-connection", storeId] as const,
  mappings: (storeId: string) => ["store-mappings", storeId] as const,
  mappingList: (storeId: string, state: MappingState) =>
    ["store-mappings", storeId, state] as const,
};

/** The line above the products: how the last reading of the store went. */
export function readingLine(lastRead: MappingsPage["lastRead"]): string {
  if (lastRead === null) return "The store's products were not read yet.";
  if (lastRead.status === "running") return "Reading the store's products…";
  if (lastRead.status === "failed" && lastRead.errorCode === "BLOCKED") {
    return `${BLOCKED} Then refresh the products.`;
  }
  if (lastRead.status === "failed") {
    return "The last reading of the store's products failed. Refresh them to try again.";
  }
  return lastRead.seen === 1 ? "1 product read." : `${lastRead.seen} products read.`;
}

/** What a list without rows says. */
export function noMappings(state: MappingState, lastRead: MappingsPage["lastRead"]): string {
  if (lastRead?.status === "running") return "They show here as they are read.";
  if (lastRead?.status === "done" && lastRead.seen > 0 && state === "unmatched") {
    return "Every product of the store is matched.";
  }
  return lastRead?.status === "done" ? "The store has no products." : "Nothing to match yet.";
}

export const waitingText = ({ neededByOrders: n }: Pick<StoreMapping, "neededByOrders">) =>
  n === 0 ? null : n === 1 ? "1 open order waits for this" : `${n} open orders wait for this`;
