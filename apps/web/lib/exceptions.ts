import type { ExceptionItem } from "@pns/shared/channels";
import { plainTab, queueHref } from "./order-queue";
import { ORDER_PARAM } from "./orders";
import { failureReason } from "./store-sync";

/** The pure parts of "Needs attention" on Overview (spec 0026 AC-15): each row in plain words. */

export const EXCEPTIONS_URL = "/api/v1/exceptions";
export const exceptionsKey = ["exceptions"] as const;
export const resolveUrl = (id: string) => `${EXCEPTIONS_URL}/${id}/resolve`;
export const RESOLVE_UNSURE =
  "No answer came back, so this may or may not be marked as done. The list shows how it is now.";

export interface ExceptionText {
  title: string;
  /** Why, and what to do. */
  detail: string;
}

const text = (title: string, ...detail: (string | null)[]): ExceptionText => ({
  title,
  detail: detail.filter((part) => part !== null).join(" "),
});

/** A reading of the store that failed: of its changes, its old orders or its products. */
function readingFailed(sourceRef: string, errorCode: string | null): ExceptionText {
  const why = failureReason(errorCode);
  switch (sourceRef) {
    case "backfill":
      return text("Old orders could not be imported", why, "Clears after the next good import.");
    case "products":
      return text(
        "The store's products could not be read",
        why,
        "Clears after the next good refresh of its products.",
      );
    default:
      return text("Orders could not be synced", why, "Clears after the next good sync.");
  }
}

/** An order of ours that is too far along to follow its store. */
function changedInStore(errorCode: string | null): ExceptionText {
  const check = "Our order was too far along to follow, so it stayed as it was. Check it by hand.";
  switch (errorCode) {
    case "ORDER_CANCELLED":
      return text("Order cancelled in the store", check);
    case "ORDER_FULFILLED":
      return text("Order fulfilled in the store", check);
    case "ADDRESS_CHANGED":
      return text("Address changed in the store", check);
    case "ITEMS_AND_ADDRESS_CHANGED":
      return text("Items and address changed in the store", check);
    default:
      return text("Items changed in the store", check);
  }
}

export function exceptionText({
  kind,
  errorCode,
  sourceRef,
}: Pick<ExceptionItem, "kind" | "errorCode" | "sourceRef">): ExceptionText {
  switch (kind) {
    case "store_sync_failed":
      return readingFailed(sourceRef, errorCode);
    case "store_disconnected":
      return text(
        "Store disconnected",
        failureReason(errorCode),
        "No orders arrive until an admin connects it again.",
      );
    case "order_unreadable":
      return text("An order could not be read", "Check it in the store.");
    case "webhook_dead":
      return text(
        "A message from the store could not be handled",
        failureReason(errorCode),
        "Check the order in the store.",
      );
    case "items_changed_in_store":
      return changedInStore(errorCode);
  }
}

/** The store's own id of what it is about, where a person needs it to look that up. */
export const storeReference = ({
  kind,
  sourceRef,
  order,
}: Pick<ExceptionItem, "kind" | "sourceRef" | "order">): string | null =>
  order === null && (kind === "order_unreadable" || kind === "webhook_dead") ? sourceRef : null;

export const timesText = (times: number): string => (times === 1 ? "once" : `${times} times`);

/** To the order's drawer, over the list that holds every order. */
export const exceptionOrderHref = (orderId: string): string =>
  `${queueHref(plainTab("all"))}&${new URLSearchParams({ [ORDER_PARAM]: orderId }).toString()}`;

/** What an empty page of the list says; a later page empties when its last row is done. */
export const emptyText = (laterPage: boolean): string =>
  laterPage ? "Nothing more on this page." : "Nothing needs attention right now.";
