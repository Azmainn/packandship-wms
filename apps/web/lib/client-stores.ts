import {
  nextStoreStatus,
  STORE_NAME_MAX,
  STORE_STATUSES,
  type StoreCommand,
  storeCommandsFrom,
  type StoreCreateInput,
  storeCreateInputSchema,
  storeRenameInputSchema,
} from "@pns/domain/browser";
import { type ClientDetail, shopDomainTakenSchema } from "@pns/shared/clients";
import { z } from "zod";
import { ApiFailure, messageOf } from "./api";
import { isUnsure, issuePaths, saveFailure } from "./clients";

/**
 * The pure parts of a client's stores in the drawer (spec 0015 AC-15): what each store offers,
 * and the forms that add and rename one. A store can be added for one sales channel only,
 * Shopify, so the add form's draft and the shop domain's text are its own. A second channel
 * brings a choice, and its own fields and texts.
 */
export type Store = ClientDetail["stores"][number];

export type StoreAction = "rename" | StoreCommand;

/** The stores as listed: the manual one first, archived ones last, else as the API gives them. */
export function storesInOrder<S extends Pick<Store, "channel" | "status">>(
  stores: readonly S[],
): S[] {
  const place = (s: S) => (s.channel === "manual" ? 0 : s.status === "archived" ? 2 : 1);
  return stores.toSorted((a, b) => place(a) - place(b));
}

/** One store's menu, from the domain's move table. An archived store is only restored. */
export function storeActions(store: Pick<Store, "channel" | "status">): readonly StoreAction[] {
  const commands = storeCommandsFrom(store);
  return store.status === "archived" ? commands : ["rename", ...commands];
}

/** True when a refused command finds the store already in the status it leads to. */
export function storeCommandLanded(command: StoreCommand, error: unknown): boolean {
  if (!(error instanceof ApiFailure) || error.code !== "STORE_STATUS_CONFLICT") return false;
  const now = z.object({ status: z.enum(STORE_STATUSES) }).safeParse(error.details);
  return (
    now.success && STORE_STATUSES.some((from) => nextStoreStatus(command, from) === now.data.status)
  );
}

/** What a command did, as a failed one says it did not. */
export const STORE_DONE = {
  pause: "paused",
  resume: "resumed",
  archive: "archived",
  restore: "restored",
} as const satisfies Record<StoreCommand, string>;

/** What an archive asks. Only a store that was connected must be connected *again*. */
export const archiveQuestion = (store: Pick<Store, "status" | "lastSyncedAt">): string =>
  `Stops new orders from this store. You can restore it later, and then it must be connected${
    store.status === "disconnected" && store.lastSyncedAt === null ? "" : " again"
  }.`;

/** A store's name for a screen reader; its shop tells it from another of the same name. */
export const storeActionsLabel = (store: Pick<Store, "name" | "shopDomain">): string =>
  `Actions for ${store.name}${store.shopDomain ? `, ${store.shopDomain}` : ""}`;

/** True when a refused add says that this client already has the shop. */
export function takenHere(error: unknown): boolean {
  if (!(error instanceof ApiFailure) || error.code !== "SHOP_DOMAIN_TAKEN") return false;
  const taken = shopDomainTakenSchema.safeParse(error.details);
  return taken.success && taken.data.sameClient;
}

/**
 * Whether the client has the very store this body asks for: its shop, under its name, and not
 * archived. After a try with no clear answer that is what became of it.
 */
export const hasStore = (
  client: Pick<ClientDetail, "stores">,
  body: Pick<StoreCreateInput, "name" | "shopDomain">,
): boolean =>
  client.stores.some(
    (s) => s.shopDomain === body.shopDomain && s.name === body.name && s.status !== "archived",
  );

/** What the "Add store" form holds: text as typed, and the channel the store is of. */
export interface NewStoreDraft {
  channel: "shopify";
  name: string;
  shopDomain: string;
}
export const EMPTY_STORE: NewStoreDraft = { channel: "shopify", name: "", shopDomain: "" };

export interface StoreErrors {
  name?: string;
  shopDomain?: string;
  /** For the whole form. */
  form?: string;
}

export const STORE_ERRORS = {
  noName: "Enter a name.",
  name: `Enter a name of 1 to ${STORE_NAME_MAX} characters on one line.`,
  shopDomain: "Enter the shop's address, ending in .myshopify.com.",
} as const;

function errorsAt(paths: readonly string[]): StoreErrors {
  return {
    ...(paths.includes("name") ? { name: STORE_ERRORS.name } : {}),
    ...(paths.includes("shopDomain") ? { shopDomain: STORE_ERRORS.shopDomain } : {}),
  };
}

function read<T>(schema: z.ZodType<T>, value: { name: string }) {
  const parsed = schema.safeParse(value);
  if (parsed.success) return { ok: true as const, body: parsed.data };
  const errors = errorsAt(parsed.error.issues.map((i) => i.path.join(".")));
  if (value.name.trim() === "") errors.name = STORE_ERRORS.noName;
  return { ok: false as const, errors };
}
/** The body of a new store, or what to fix first: the API's own rule. */
export const readNewStore = (draft: NewStoreDraft) => read(storeCreateInputSchema, draft);
export const readStoreName = (name: string) => read(storeRenameInputSchema, { name });

/** A refused save under the field it names; anything else shows on the form. */
export function storeErrors(error: unknown): StoreErrors {
  if (error instanceof ApiFailure) {
    // The server's own sentence says whose it is.
    if (error.code === "SHOP_DOMAIN_TAKEN") return { shopDomain: error.message };
    if (error.code === "VALIDATION_FAILED") {
      const errors = errorsAt(issuePaths(error));
      if (errors.name || errors.shopDomain) return errors;
    }
  }
  return { form: isUnsure(error) ? saveFailure(error, "store") : messageOf(error) };
}
