import { backfillInputSchema, type SyncRun } from "@pns/shared/channels";
import { ApiFailure, messageOf } from "./api";
import { BLOCKED, channelPath } from "./store-connection";

/** The pure parts of bringing in a store's open orders, in the client drawer (spec 0022 AC-14). */

/** The newest runs: far more than one page of them says nothing new. */
const RUNS_SHOWN = 50;
export const backfillUrl = (clientId: string, storeId: string) =>
  `${channelPath(clientId, storeId)}/backfill`;
export const syncRunsUrl = (clientId: string, storeId: string) =>
  `${channelPath(clientId, storeId)}/sync-runs?limit=${RUNS_SHOWN}`;
export const syncRunsKey = (storeId: string) => ["store-sync-runs", storeId] as const;

export const lastBackfill = (runs: readonly SyncRun[]): SyncRun | undefined =>
  runs.find((run) => run.kind === "backfill");

export type FromErrors = { from?: string; form?: string };

/** The body that starts an import, or what is wrong with the day. */
export function readFrom(
  from: string,
): { ok: true; body: { from: string } } | { ok: false; errors: FromErrors } {
  const parsed = backfillInputSchema.safeParse({ from });
  return parsed.success
    ? { ok: true, body: parsed.data }
    : { ok: false, errors: { from: "Pick a day." } };
}

/** A refused start: a day out of range at its field, anything else on the form. */
export function fromErrors(error: unknown): FromErrors {
  if (error instanceof ApiFailure) {
    if (error.code === "FROM_TOO_OLD") return { from: "Pick a day in the last 59 days." };
    if (error.code === "FROM_IN_FUTURE") return { from: "Pick today or an earlier day." };
  }
  return { form: messageOf(error) };
}

/** Whether an import from this day goes on where the last one stopped (AC-18). */
export const carriesOn = (last: SyncRun | undefined, from: string): boolean =>
  last?.status === "failed" && last.from === from;

/** Why the last import stopped, and what to do. */
function failureText(errorCode: string | null): string {
  switch (errorCode) {
    case "STORE_NOT_ACTIVE":
      return "The import stopped because the store is paused. Resume the store, then import again.";
    case "CLIENT_ARCHIVED":
      return "The import stopped because the client is archived.";
    case "STORE_DISCONNECTED":
    case "STORE_NOT_CONNECTED":
    case "TOKEN_REFUSED":
      return "The import stopped because the store was disconnected. Connect it, then import again.";
    case "ACCESS_MISSING":
      return "Shopify did not let us read the orders. Check the app's access to orders and customer data in Shopify, then import again.";
    case "BLOCKED":
      return `${BLOCKED} Then import again.`;
    case "RUN_LOST":
      return "The import made no progress for 2 hours, so it was stopped. Import again and it carries on from there.";
    default:
      return "The import stopped before the end. Import again.";
  }
}

/** The line about the store's last import, or about another reading that is in its way. */
export function importLine(runs: readonly SyncRun[]): string {
  const last = lastBackfill(runs);
  if (last?.status === "running") return "Importing orders…";
  if (runs.some((run) => run.status === "running")) {
    return "The store is being read now. You can import its orders when that is done.";
  }
  if (last === undefined) return "No orders were imported yet.";
  return last.status === "failed" ? failureText(last.errorCode) : "The last import is done.";
}

/** What an import did, count by count. The ones that need a look show only when there are any. */
export function importCounts(run: SyncRun): { label: string; count: number }[] {
  return [
    { label: "New orders", count: run.created },
    { label: "Already here", count: run.alreadyThere },
    { label: "Nothing to ship", count: run.skipped },
    ...(run.refused > 0 ? [{ label: "Refused", count: run.refused }] : []),
    ...(run.unreadable > 0 ? [{ label: "Could not be read", count: run.unreadable }] : []),
  ];
}
