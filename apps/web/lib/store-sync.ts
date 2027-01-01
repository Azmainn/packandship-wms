import {
  STORE_SYNC_KINDS,
  type StoreSyncInput,
  type StoreSyncResult,
  type StoreSyncStatus,
  type SyncRun,
} from "@pns/shared/channels";
import { BLOCKED } from "./store-connection";

/**
 * The pure parts of "Sync orders" and of a store's last sync (spec 0026 AC-13, AC-15): the
 * calls, and what the screens say.
 */

export const STORE_SYNC_URL = "/api/v1/stores/sync";
export const storeSyncUrl = (clientId: string | null): string =>
  clientId === null
    ? STORE_SYNC_URL
    : `${STORE_SYNC_URL}?${new URLSearchParams({ clientId }).toString()}`;
/** The picked client, or every store in the caller's scope. */
export const storeSyncBody = (clientId: string | null): StoreSyncInput =>
  clientId === null ? {} : { clientId };
export const storeSyncKey = (clientId: string | null) => ["store-sync", clientId] as const;

export const SYNC_UNSURE =
  "No answer came back, so the sync may or may not have started. Look at the last synced time in a few minutes.";

/** Whether a store was synced since the other reading. */
export const syncMoved = (
  before: StoreSyncStatus | undefined,
  now: StoreSyncStatus | undefined,
): boolean =>
  before !== undefined &&
  now !== undefined &&
  (before.lastSyncedAt !== now.lastSyncedAt || before.neverSynced !== now.neverSynced);

/** Said after the time, for the stores that time says nothing about. */
export const neverSyncedText = ({ neverSynced: n }: Pick<StoreSyncStatus, "neverSynced">) =>
  n === 0 ? "" : n === 1 ? ", 1 store not yet" : `, ${n} stores not yet`;

/** "Cedar shop was", "3 stores were". */
function who(names: readonly string[], [one, many]: readonly [string, string]): string {
  return names.length === 1 ? `${names[0]} ${one}` : `${names.length} stores ${many}`;
}

/** What "Sync orders" did, store by store in as few words as it takes (AC-13). */
export function syncAnswer({ stores }: StoreSyncResult): { started: boolean; text: string } {
  const of = (result: StoreSyncResult["stores"][number]["result"]) =>
    stores.filter((store) => store.result === result).map((store) => store.name);
  const [started, recent, busy] = [of("started"), of("recently_synced"), of("busy")];
  const parts = [
    ...(started.length > 0
      ? [`Sync started for ${started.length === 1 ? started[0] : `${started.length} stores`}.`]
      : []),
    ...(busy.length > 0 ? [`${who(busy, ["is", "are"])} being synced already.`] : []),
    ...(recent.length > 0
      ? [`${who(recent, ["was", "were"])} checked in the last minute and left out.`]
      : []),
  ];
  return {
    started: started.length > 0,
    text: parts.length > 0 ? parts.join(" ") : "No store is connected, so nothing was synced.",
  };
}

/** Why a store could not be read, and what to do; null for a code that tells a person nothing. */
export function failureReason(errorCode: string | null): string | null {
  switch (errorCode) {
    case "UNAVAILABLE":
      return "Shopify did not answer.";
    case "BLOCKED":
      return BLOCKED;
    case "ACCESS_MISSING":
      return "Shopify did not let us read the orders. Check the app's access to orders and customer data in Shopify.";
    case "BAD_ANSWER":
      return "Shopify's answer could not be read.";
    case "TOKEN_REFUSED":
      return "Shopify no longer accepts our access.";
    case "APP_UNINSTALLED":
      return "Our app was removed from the shop.";
    case "RUN_LOST":
      return "It made no progress for 2 hours, so it was stopped.";
    default:
      return null;
  }
}

/** A person ended these runs, or the store's own status says it already. */
const ENDED_BY_US: readonly (string | null)[] = [
  "STORE_NOT_ACTIVE",
  "CLIENT_ARCHIVED",
  "STORE_DISCONNECTED",
];

/** How a store's newest sync goes, when that is worth a line (AC-15). */
export function syncState(runs: readonly SyncRun[]): "running" | { failed: string } | null {
  const last = runs.find((run) => (STORE_SYNC_KINDS as readonly string[]).includes(run.kind));
  if (last?.status === "running") return "running";
  if (last?.status !== "failed" || ENDED_BY_US.includes(last.errorCode)) return null;
  return { failed: ["The last sync failed.", failureReason(last.errorCode)].join(" ").trim() };
}
