import {
  checkAddress,
  EARLY_ORDER_STATUSES,
  isDirectOrderSource,
  normalizeShipTo,
  ORDER_STATUS_LABELS,
  READINESS_BLOCKER_LABELS,
  SHIP_TO_REGIONS,
} from "@pns/domain/browser";
import { orderShipToInputSchema } from "@pns/shared/orders";
import { z } from "zod";
import { ApiFailure, messageOf } from "./api";
import { awaitsStockAnswer, type OrderDetail, orderUrl } from "./order-detail";
import {
  addressErrors,
  EMPTY_ORDER_DRAFT,
  type OrderErrors,
  type OrderProduct,
  orderErrorsAt,
  saveUnclear,
  type ShipToField,
} from "./orders";

/**
 * Editing an order in its drawer (specs 0019 and 0028): which parts may be edited, what the
 * forms hold and send, and what an answer means. Pure.
 */

/** The part of an order a form is open for. */
export type EditPart = { kind: "address" } | { kind: "items" } | { kind: "line"; lineId: string };
export type ShipToDraft = Record<ShipToField, string>;

type Editable = Pick<OrderDetail, "status" | "source" | "lines">;
/** Until it is in work or has a label. */
const isEditable = ({ status }: Editable): boolean =>
  (EARLY_ORDER_STATUSES as readonly OrderDetail["status"][]).includes(status);
/** Where a typed line waits for its product. */
const MATCHABLE: readonly OrderDetail["status"][] = ["NEW", "ON_HOLD"];

/** True while this part of the order may be edited. */
export function partIsOpen(order: Editable, part: EditPart): boolean {
  if (part.kind === "address") return isEditable(order);
  // A store's items change in the store, and are matched by its own mapping, never by hand.
  if (!isDirectOrderSource(order.source)) return false;
  if (part.kind === "items") return isEditable(order);
  return (
    MATCHABLE.includes(order.status) &&
    order.lines.some((line) => line.id === part.lineId && line.sku === null)
  );
}

/**
 * The buttons that open a form (0019 AC-12, 0028 AC-9): one for the address, one for the items
 * or the words that say where they change, and one at each line without a product.
 */
export function editOpeners(
  order: Editable,
  { canEdit, formIsOpen }: { canEdit: boolean; formIsOpen: boolean },
): { address: boolean; items: "edit" | "in-store" | null; lines: ReadonlySet<string> } {
  if (!canEdit || formIsOpen) return { address: false, items: null, lines: new Set() };
  return {
    address: partIsOpen(order, { kind: "address" }),
    items: partIsOpen(order, { kind: "items" })
      ? "edit"
      : isEditable(order) && !isDirectOrderSource(order.source)
        ? "in-store"
        : null,
    lines: new Set(
      order.lines.flatMap(({ id }) => (partIsOpen(order, { kind: "line", lineId: id }) ? id : [])),
    ),
  };
}

/** The address form's first values. A state that is no code of the list starts empty. */
export function shipToDraftOf(shipTo: OrderDetail["shipTo"]): ShipToDraft {
  const fields = Object.keys(EMPTY_ORDER_DRAFT.shipTo) as ShipToField[];
  const draft = Object.fromEntries(fields.map((f) => [f, shipTo[f] ?? ""])) as ShipToDraft;
  const known = SHIP_TO_REGIONS.some(({ code }) => code === draft.region);
  return known ? draft : { ...draft, region: "" };
}

/** The address as it is sent, or what is wrong with it: the server's own checks, before the call. */
export function readShipTo(draft: ShipToDraft, expectedVersion: number) {
  const problems = checkAddress(normalizeShipTo({ ...draft, country: "US" }), "US");
  const parsed = orderShipToInputSchema.safeParse({
    expectedVersion,
    // A field left empty is stored as none, also when it held a value before.
    shipTo: Object.fromEntries(Object.entries(draft).filter(([, text]) => text.trim() !== "")),
  });
  if (parsed.success && problems.length === 0) return { ok: true as const, body: parsed.data };
  const broken = parsed.success ? [] : parsed.error.issues.map((i) => i.path.join("."));
  return { ok: false as const, errors: { ...addressErrors(problems), ...orderErrorsAt(broken) } };
}

export const editUrl = (orderId: string, part: EditPart): string =>
  part.kind === "address"
    ? `${orderUrl(orderId)}/ship-to`
    : part.kind === "items"
      ? `${orderUrl(orderId)}/lines`
      : `${orderUrl(orderId)}/lines/${part.lineId}/sku`;

export const matchQuestion = (title: string, product: Pick<OrderProduct, "sku" | "name">): string =>
  `Match "${title}" to ${product.sku}, ${product.name}?`;

/** Said when the order moved on, and the part is still open: what was typed stays. */
export const ORDER_CHANGED = "This order changed. Check it and save again.";
/**
 * Whether someone else changed the very part that is being edited since the form saw the order.
 * A save names the order's newest version, so without this it would undo their work unseen.
 */
export function partMoved(
  seen: Pick<OrderDetail, "shipTo" | "lines">,
  now: Pick<OrderDetail, "shipTo" | "lines">,
  { kind }: EditPart,
): boolean {
  const partOf = ({ shipTo, lines }: typeof seen) =>
    JSON.stringify(
      kind === "address" ? shipTo : lines.map(({ id, quantity, sku }) => [id, quantity, sku?.id]),
    );
  return kind !== "line" && partOf(seen) !== partOf(now);
}
/** Said then. The typed address stays; the items start again from what the order has now. */
export const PART_MOVED = {
  address:
    "Someone else changed this address meanwhile. Save again to replace it, or cancel to keep theirs.",
  items:
    "Someone else changed these items meanwhile. This is what the order has now. Make your change again.",
} as const;

/** Said when it moved on and there is nothing left to do here. */
export const CHANGED_BY_OTHER = "This order was changed by someone else. Nothing was saved.";
const PRODUCT_REFUSED = "This product can't be used. Pick another.";

/**
 * What a failed save means (AC-15). `unclear`: it may be saved, and only "Check again" is left.
 * `conflict`: the order must be read again to know whether the part is still open. `closed`: it
 * is not. `refused`: the form stays, with the errors.
 */
export type EditFailure =
  | { kind: "unclear" | "conflict" }
  | { kind: "closed"; text: string }
  | { kind: "refused"; errors: OrderErrors; productRefused: boolean };

/** Refusals whose own words say why, and what to do. */
const SAYS_WHY: ReadonlySet<string> = new Set([
  "ORDER_IN_PROCESS",
  "ORDER_HAS_ACTIVE_LABEL",
  "ITEMS_CHANGE_IN_STORE",
]);

const addressSchema = z.object({ addressProblems: z.array(z.string()) });
const issuesSchema = z.object({ issues: z.array(z.object({ path: z.string() })) });

export function editFailure(error: unknown, again: boolean): EditFailure {
  if (saveUnclear(error, again)) return { kind: "unclear" };
  const refused = (errors: OrderErrors, productRefused = false): EditFailure => ({
    kind: "refused",
    errors,
    productRefused,
  });
  const form = refused({ form: messageOf(error) });
  if (!(error instanceof ApiFailure)) return form;
  if (error.code === "ORDER_VERSION_CONFLICT") return { kind: "conflict" };
  // Of the items form: another product is all it needs.
  if (error.code === "SKU_NOT_ACTIVE" || error.code === "SKU_ON_ORDER") return form;
  if (error.status === 409) {
    return {
      kind: "closed",
      text: SAYS_WHY.has(error.code) ? messageOf(error) : CHANGED_BY_OTHER,
    };
  }
  if (error.code === "ADDRESS_INCOMPLETE") {
    const parsed = addressSchema.safeParse(error.details);
    const errors = addressErrors(parsed.success ? parsed.data.addressProblems : []);
    return Object.keys(errors).length > 0 ? refused(errors) : form;
  }
  if (error.code === "VALIDATION_FAILED") {
    const parsed = issuesSchema.safeParse(error.details);
    const paths = parsed.success ? parsed.data.issues.map((i) => i.path) : [];
    if (paths.includes("skuId")) return refused({ form: PRODUCT_REFUSED }, true);
    const errors = orderErrorsAt(paths);
    return Object.keys(errors).length > 0 ? refused(errors) : form;
  }
  return form;
}

const MAY_NOT_BE_SAVED = {
  address: "The address may not be saved.",
  items: "The items may not be saved.",
  line: "The match may not be saved.",
} as const;

/** What the form says while the outcome is not known. */
export function editUnclearText(kind: EditPart["kind"], error: unknown): string {
  const next = "Check again asks once more and never saves it twice.";
  return error instanceof ApiFailure && error.status === 401
    ? `${MAY_NOT_BE_SAVED[kind]} Your session has ended: sign in again in a new tab first. ${next}`
    : `${MAY_NOT_BE_SAVED[kind]} ${next}`;
}
/** The toast once the form is gone. Opening the order brings it back, to ask again. */
export const editMayExist = (kind: EditPart["kind"]): string =>
  `${MAY_NOT_BE_SAVED[kind]} Open the order again and choose Check again.`;

const SAVED = {
  address: "Address saved.",
  items: "Items saved.",
  line: "Product matched.",
} as const;
export const NOT_SAVED = {
  address: "Address not saved.",
  items: "Items not saved.",
  line: "Product not matched.",
} as const;

/** The toast after a save, from the answer alone (AC-16). */
export function editSavedToast(
  kind: EditPart["kind"],
  { number, status, blockers }: Pick<OrderDetail, "number" | "status" | "blockers">,
): string {
  const order = `Order ${number}`;
  const result = () => {
    if (status === "READY_TO_SHIP") return `${order} is ready to ship.`;
    if (status === "ON_HOLD") return `${order} stays on hold.`;
    if (awaitsStockAnswer({ status, blockers })) return `${order} is being checked for stock.`;
    if ((status === "NEW" || status === "AWAITING_STOCK") && blockers.length > 0) {
      const reasons = blockers.map((b) => READINESS_BLOCKER_LABELS[b]).join(", ");
      return `${order} still can't ship: ${reasons}.`;
    }
    // A save asked about again, after the order moved on: only its status is left to say.
    return `Its status is ${ORDER_STATUS_LABELS[status]}.`;
  };
  return `${SAVED[kind]} ${result()}`;
}
