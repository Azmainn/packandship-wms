/** A run that reads a store (spec 0022): old orders, the regular look, one by hand, products. */
export const SYNC_RUN_KINDS = ["backfill", "poll", "manual", "products"] as const;
export type SyncRunKind = (typeof SYNC_RUN_KINDS)[number];

export const SYNC_RUN_STATUSES = ["running", "done", "failed"] as const;
export type SyncRunStatus = (typeof SYNC_RUN_STATUSES)[number];

/** What needs a person's look (spec 0022; the screen comes with spec 0026). */
export const EXCEPTION_KINDS = [
  "store_sync_failed",
  "store_disconnected",
  "order_unreadable",
  "webhook_dead",
  "items_changed_in_store",
] as const;
export type ExceptionKind = (typeof EXCEPTION_KINDS)[number];
