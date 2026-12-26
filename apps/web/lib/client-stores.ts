import {
  nextStoreStatus,
  STORE_NAME_MAX,
  STORE_STATUSES,
  type StoreCommand,
  storeCommandsFrom,
  storeCreateInputSchema,
  storeRenameInputSchema,
} from "@pns/domain/browser";
import { type ClientDetail, shopDomainTakenSchema } from "@pns/shared/clients";
import { z } from "zod";
import { ApiFailure, messageOf } from "./api";
import { isUnsure, issuePaths, saveFailure } from "./clients";

/**
 * The pure parts of a client's stores in the drawer (spec 0015 AC-15): what each store offers,
 * and the forms that add and rename one. What only one sales channel needs is named after its
 * own field; every text is the same for all of them.
 */
export type Store = ClientDetail["stores"][number];

export type StoreAction = "rename" | StoreCommand;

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
  name: `Enter a name of 1 to ${STORE_NAME_MAX} characters on one line.`,
  shopDomain: "Use the shop's own address, such as yourshop.myshopify.com.",
} as const;

function errorsAt(paths: readonly string[]): StoreErrors {
  return {
    ...(paths.includes("name") ? { name: STORE_ERRORS.name } : {}),
    ...(paths.includes("shopDomain") ? { shopDomain: STORE_ERRORS.shopDomain } : {}),
  };
}

function read<T>(schema: z.ZodType<T>, value: unknown) {
  const parsed = schema.safeParse(value);
  return parsed.success
    ? { ok: true as const, body: parsed.data }
    : {
        ok: false as const,
        errors: errorsAt(parsed.error.issues.map((i) => i.path.join("."))),
      };
}
/** The body of a new store, or what to fix first: the API's own rule. */
export const readNewStore = (draft: NewStoreDraft) => read(storeCreateInputSchema, draft);
export const readStoreName = (name: string) => read(storeRenameInputSchema, { name });

/** A refused save under the field it names; anything else shows on the form. */
export function storeErrors(error: unknown): StoreErrors {
  if (error instanceof ApiFailure) {
    if (error.code === "SHOP_DOMAIN_TAKEN") {
      const taken = shopDomainTakenSchema.safeParse(error.details);
      return {
        shopDomain:
          taken.success && taken.data.sameClient
            ? "This shop is already on this client. Restore it from the list if it is archived."
            : "This shop is already linked to another client.",
      };
    }
    if (error.code === "VALIDATION_FAILED") {
      const errors = errorsAt(issuePaths(error));
      if (errors.name || errors.shopDomain) return errors;
    }
  }
  return { form: isUnsure(error) ? saveFailure(error, "store") : messageOf(error) };
}
