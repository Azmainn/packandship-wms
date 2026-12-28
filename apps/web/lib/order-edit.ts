import {
  checkAddress,
  isDirectOrderSource,
  normalizeShipTo,
  ORDER_STATUS_LABELS,
  READINESS_BLOCKER_LABELS,
  SHIP_TO_REGIONS,
} from "@pns/domain/browser";
import { orderShipToInputSchema } from "@pns/shared/orders";
import { z } from "zod";
import { ApiFailure, messageOf } from "./api";
import { type OrderDetail, orderUrl } from "./order-detail";
import {
  addressErrors,
  EMPTY_ORDER_DRAFT,
  type OrderErrors,
  type OrderProduct,
  orderErrorsAt,
  saveUnclear,
  type ShipToField,
} from "./orders";
import { awaitsStockAnswer } from "./stock-answer";

/**
 * Completing an incomplete order (spec 0019): which parts the drawer offers to complete, what
 * the two forms hold and send, and what an answer means. Pure.
 */

/** The part of an order a form is open for. */
export type EditPart = { kind: "address" } | { kind: "line"; lineId: string };
export type ShipToDraft = Record<ShipToField, string>;

/** Only an order that still waits, or is held, may be completed. */
const EDITABLE: readonly OrderDetail["status"][] = ["NEW", "ON_HOLD"];

/** True while this part of the order still has its gap, so it may be completed. */
export function partIsOpen(
  order: Pick<OrderDetail, "status" | "source" | "addressProblems" | "lines">,
  part: EditPart,
): boolean {
  if (!EDITABLE.includes(order.status)) return false;
  if (part.kind === "address") return order.addressProblems.length > 0;
  // A store's lines are matched by that store's own mapping (feature 23), never by hand.
  return (
    isDirectOrderSource(order.source) &&
    order.lines.some((line) => line.id === part.lineId && line.sku === null)
  );
}

/** The buttons that open a form (AC-12): the address's words, and the lines that have one. */
export function editOpeners(
  order: Pick<OrderDetail, "status" | "source" | "addressProblems" | "lines" | "shipTo">,
  { canEdit, formIsOpen }: { canEdit: boolean; formIsOpen: boolean },
): { address: "Add address" | "Fix address" | null; lines: ReadonlySet<string> } {
  if (!canEdit || formIsOpen) return { address: null, lines: new Set() };
  const { country: _, unreadable, ...fields } = order.shipTo;
  const stored = !unreadable && Object.values(fields).some(Boolean);
  return {
    address: partIsOpen(order, { kind: "address" })
      ? stored
        ? "Fix address"
        : "Add address"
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
  const problems = checkAddress(normalizeShipTo({ ...draft, country: "US" }));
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
    : `${orderUrl(orderId)}/lines/${part.lineId}/sku`;

export const matchQuestion = (title: string, product: Pick<OrderProduct, "sku" | "name">): string =>
  `Match "${title}" to ${product.sku}, ${product.name}?`;

/** Said when the order moved on, and the part is still open: what was typed stays. */
export const ORDER_CHANGED = "This order changed. Check it and save again.";
/** Said when it moved on and there is nothing left to complete here. */
export const CHANGED_BY_OTHER = "This order was changed by someone else. Nothing was saved.";
const PRODUCT_REFUSED = "This product can't be used. Pick another.";

/**
 * What a failed save means (AC-15). `unclear`: it may be saved, and only "Check again" is left.
 * `conflict`: the order must be read again to know whether the part is still open. `closed`: it
 * is not. `refused`: the form stays, with the errors.
 */
export type EditFailure =
  | { kind: "unclear" | "conflict" | "closed" }
  | { kind: "refused"; errors: OrderErrors; productRefused: boolean };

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
  if (error.status === 409) {
    return { kind: error.code === "ORDER_VERSION_CONFLICT" ? "conflict" : "closed" };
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

const SAVED = { address: "Address saved.", line: "Product matched." } as const;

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
