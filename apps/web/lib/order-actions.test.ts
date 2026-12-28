import { permissionsFor, ROLES, type Role } from "@pns/domain";
import { ORDER_STATUSES } from "@pns/domain/browser";
import { DECLINE_REASON_MAX } from "@pns/shared/order-actions";
import { describe, expect, it } from "vitest";
import { ApiFailure, ApiTimeout } from "./api";
import {
  type ActionDraft,
  actionFailure,
  actionText,
  actionToast,
  actionUnclearText,
  actionUrl,
  afterMoved,
  ANSWER_THE_REQUEST,
  bulkOutcome,
  bulkText,
  EMPTY_ACTION,
  isMainAction,
  LOOK_AGAIN,
  type OrderAction,
  orderActionsFor,
  readAction,
  readBulk,
} from "./order-actions";
import type { OrderDetail } from "./order-detail";
import { CHANGED_BY_OTHER } from "./order-edit";

const at = "2026-12-28T10:00:00.000Z";
const by = { kind: "staff", name: "Sam Example" } as const;
const NEW = { status: "NEW", hold: null } as const;
const HELD = { status: "ON_HOLD", hold: { reason: "stock_problem", at, by } } as const;
const ASKED = { status: "ON_HOLD", hold: { reason: "cancellation_requested", at, by } } as const;
const as = (role: Role) => ({ permissions: [...permissionsFor(role)] });
const draft = (over: Partial<ActionDraft> = {}): ActionDraft => ({ ...EMPTY_ACTION, ...over });

describe("orderActionsFor (spec 0023 AC-12)", () => {
  const table = (order: Pick<OrderDetail, "status" | "hold">) =>
    Object.fromEntries(ROLES.map((role) => [role, orderActionsFor(order, as(role))]));

  it("each role gets the actions it holds, for an order that waits or is ready", () => {
    for (const status of ["NEW", "AWAITING_STOCK", "READY_TO_SHIP"] as const) {
      expect(table({ status, hold: null }), status).toEqual({
        admin: ["cancel", "hold"],
        supervisor: ["cancel", "hold"],
        operator: ["hold"],
        finance: [],
        client_admin: ["request"],
        client_viewer: [],
      });
    }
  });

  it("an order on hold is released or cancelled; a client may still ask", () => {
    expect(table(HELD)).toEqual({
      admin: ["cancel", "release"],
      supervisor: ["cancel", "release"],
      operator: [],
      finance: [],
      client_admin: ["request"],
      client_viewer: [],
    });
  });

  it("an open request shows only Decline and Confirm cancellation, and only to who may answer", () => {
    expect(table(ASKED)).toEqual({
      admin: ["decline", "confirm"],
      supervisor: ["decline", "confirm"],
      operator: [],
      finance: [],
      client_admin: [],
      client_viewer: [],
    });
  });

  it("any later status has none, and no footer has two main buttons", () => {
    const early = ["NEW", "AWAITING_STOCK", "READY_TO_SHIP", "ON_HOLD"];
    for (const status of ORDER_STATUSES.filter((s) => !early.includes(s))) {
      for (const actions of Object.values(table({ status, hold: null }))) {
        expect(actions, status).toEqual([]);
      }
    }
    for (const order of [NEW, HELD, ASKED]) {
      for (const actions of Object.values(table(order))) {
        expect(actions.filter(isMainAction).length).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe("actionText", () => {
  const order = { number: "PS-000123", source: "manual", hold: null } as const;
  const said = (action: OrderAction, over: object = {}) =>
    actionText(action, { ...order, ...over }).description.join(" ");

  it("AC-12: a cancel of a store order says that the store's order stays", () => {
    const words = "This does not cancel the order in the store";
    for (const action of ["cancel", "confirm"] as const) {
      expect(said(action, { source: "shopify" })).toContain(words);
      expect(said(action)).not.toContain(words);
      expect(said(action, { source: "csv" })).not.toContain(words);
    }
  });

  it("AC-7: the decline dialog names the hold that comes back, else says it is released", () => {
    const hold = { ...ASKED.hold, replaced: "payment_or_fraud_check" };
    expect(said("decline", { hold })).toContain("comes back: Payment or fraud check.");
    expect(said("decline", { hold })).not.toContain("released");
    expect(said("decline", { hold: ASKED.hold })).toContain("The order is released.");
  });

  it("no closing button reads as the cancel itself", () => {
    for (const action of ["cancel", "confirm", "decline", "request"] as const) {
      expect(actionText(action, order).dismiss).toBe("Go back");
    }
  });
});

describe("readAction", () => {
  const body = (action: OrderAction, over: Partial<ActionDraft>) => {
    const reading = readAction(action, draft(over), 7);
    return reading.ok ? reading.body : reading.errors;
  };

  it("AC-2: a hold needs a reason, and a note for Other", () => {
    expect(body("hold", {})).toEqual({ reason: "Choose a reason." });
    expect(body("hold", { reason: "other", words: " \n" })).toEqual({
      words: "Say what the reason is.",
    });
    // No version: a hold stops the order as it is, whatever changed.
    expect(body("hold", { reason: "stock_problem", words: "" })).toEqual({
      reason: "stock_problem",
      showToClient: false,
    });
    expect(body("hold", { reason: "other", words: " Box is torn ", show: true })).toEqual({
      reason: "other",
      note: "Box is torn",
      showToClient: true,
    });
  });

  it("AC-3: a release sends the version, and says who reads the note only with a note", () => {
    expect(body("release", { show: true })).toEqual({ expectedVersion: 7 });
    expect(body("release", { words: "Checked", show: true })).toEqual({
      expectedVersion: 7,
      note: "Checked",
      showToClient: true,
    });
  });

  it("AC-4, AC-6: a cancel needs a reason; a confirm may leave it to the client's words", () => {
    expect(body("cancel", { words: "  " })).toEqual({ words: "Say why the order is cancelled." });
    expect(body("cancel", { words: "Twice" })).toEqual({
      expectedVersion: 7,
      reason: "Twice",
      showToClient: false,
    });
    expect(body("confirm", {})).toEqual({ expectedVersion: 7, showToClient: false });
  });

  it("AC-5, AC-7: a request needs a message, a decline a reason that fits its note", () => {
    expect(body("request", {})).toEqual({ words: "Say why the order should be cancelled." });
    expect(body("request", { words: "Ordered twice" })).toEqual({ message: "Ordered twice" });
    expect(body("decline", {})).toEqual({ words: "Say why the request is declined." });
    expect(body("decline", { words: "x".repeat(DECLINE_REASON_MAX) })).toMatchObject({
      expectedVersion: 7,
    });
    expect(body("decline", { words: "x".repeat(DECLINE_REASON_MAX + 1) })).toEqual({
      words: "Write up to 1,977 characters.",
    });
    for (const action of ["hold", "release", "cancel", "confirm", "request"] as const) {
      expect(body(action, { reason: "other", words: "x".repeat(2_001) }), action).toEqual({
        words: "Write up to 2,000 characters.",
      });
    }
  });

  it("the URLs: a confirm is a cancel", () => {
    expect(actionUrl("o-1", "confirm")).toBe("/api/v1/orders/o-1/cancel");
    expect(actionUrl("o-1", "decline")).toBe("/api/v1/orders/o-1/cancellation-request/decline");
    expect(actionUrl("o-1", "request")).toBe("/api/v1/orders/o-1/cancellation-request");
  });
});

describe("what an answer means", () => {
  const refusal = (status: number, code: string, details?: unknown) =>
    new ApiFailure(status, code, "The server's words", details);

  it("no clear answer is never a no, and a plain no settles a repeat", () => {
    for (const error of [new ApiTimeout(true), new TypeError("x"), refusal(502, "X")]) {
      expect(actionFailure("hold", error, false)).toEqual({ kind: "unclear" });
    }
    // Signed out meanwhile says nothing about the first try.
    expect(actionFailure("hold", refusal(401, "UNAUTHENTICATED"), true).kind).toBe("unclear");
    expect(actionFailure("hold", refusal(401, "UNAUTHENTICATED"), false).kind).toBe("refused");
    expect(actionFailure("hold", refusal(409, "ILLEGAL_TRANSITION"), true).kind).toBe("moved");
    expect(actionUnclearText(refusal(401, "UNAUTHENTICATED"))).toContain("sign in again");
    expect(actionUnclearText(new ApiTimeout(true))).toMatch(/^It is not known .*Check again/);
  });

  it("a refusal shows at its field, else on the form", () => {
    const errors = (action: OrderAction, error: ApiFailure) => {
      const failure = actionFailure(action, error, false);
      return failure.kind === "refused" ? failure.errors : failure.kind;
    };
    expect(errors("confirm", refusal(422, "REASON_REQUIRED"))).toEqual({
      words: "Type a reason: the client's words can't be read.",
    });
    expect(errors("hold", refusal(422, "NOTE_REQUIRED"))).toEqual({
      words: "Say what the reason is.",
    });
    const issues = (path: string) => ({ issues: [{ path, code: "custom" }] });
    expect(errors("request", refusal(422, "VALIDATION_FAILED", issues("message")))).toEqual({
      words: "Write up to 2,000 characters.",
    });
    expect(errors("hold", refusal(422, "VALIDATION_FAILED", issues("reason")))).toEqual({
      reason: "Choose a reason.",
    });
    for (const error of [
      refusal(422, "VALIDATION_FAILED", issues("expectedVersion")),
      refusal(422, "VALIDATION_FAILED"),
      refusal(403, "FORBIDDEN"),
    ]) {
      expect(errors("cancel", error)).toEqual({ form: "The server's words" });
    }
  });

  it("AC-3: after a change the person is asked again while the action still fits", () => {
    const admin = as("admin");
    expect(afterMoved("release", HELD, admin)).toEqual({ stay: true, text: LOOK_AGAIN });
    // Not read: nothing says that it no longer fits.
    expect(afterMoved("release", null, admin)).toEqual({ stay: true, text: LOOK_AGAIN });
    expect(afterMoved("release", NEW, admin)).toEqual({ stay: false, text: CHANGED_BY_OTHER });
    expect(afterMoved("decline", HELD, admin)).toEqual({ stay: false, text: CHANGED_BY_OTHER });
  });

  it("a request that came meanwhile is answered first (Ayaz, 28 Dec 2026)", () => {
    expect(ANSWER_THE_REQUEST).toBe(
      "The client asked to cancel this order. Confirm or decline the request first.",
    );
    for (const action of ["release", "cancel"] as const) {
      expect(afterMoved(action, ASKED, as("supervisor"))).toEqual({
        stay: false,
        text: ANSWER_THE_REQUEST,
      });
    }
    // An operator can't answer it, so is not told to.
    expect(afterMoved("hold", ASKED, as("operator")).text).toBe(CHANGED_BY_OTHER);
    expect(afterMoved("request", ASKED, as("client_admin")).text).toBe(
      "A cancellation was already requested for this order.",
    );
  });

  it("AC-11: the toast says where the order is now, also for a late repeat", () => {
    const order = { number: "PS-000123", blockers: [], ...HELD };
    const ready = { ...order, status: "READY_TO_SHIP", hold: null } as const;
    expect(actionToast("hold", order)).toBe("Order PS-000123 is on hold.");
    expect(actionToast("hold", ready)).toBe(
      "Order PS-000123 was put on hold. It is ready to ship.",
    );
    expect(actionToast("release", ready)).toBe("Order PS-000123 released. It is ready to ship.");
    expect(actionToast("release", { ...ready, status: "NEW", blockers: ["stock_pending"] })).toBe(
      "Order PS-000123 released. Its stock is being checked.",
    );
    expect(
      actionToast("release", { ...ready, status: "NEW", blockers: ["address_incomplete"] }),
    ).toBe("Order PS-000123 released. It can't ship yet: Address incomplete.");
    expect(actionToast("decline", order)).toBe(
      "Order PS-000123: request declined. It is on hold: Stock problem.",
    );
    expect(actionToast("confirm", { ...ready, status: "CANCELLED" })).toBe(
      "Order PS-000123 cancelled.",
    );
    expect(actionToast("release", { ...ready, status: "PROCESSING" })).toBe(
      "Order PS-000123 released. Its status is Processing.",
    );
  });
});

describe("bulk (AC-10)", () => {
  const orders = Array.from({ length: 50 }, (_, i) => ({
    id: `id-${i}`,
    number: `PS-${i}`,
    orderVersion: i + 1,
  }));
  type Code = Parameters<typeof bulkOutcome>[1]["results"][number]["result"];
  const answer = (codes: Record<number, Code>) => ({
    results: orders.map(({ id }, i) => ({ orderId: id, result: codes[i] ?? ("ok" as const) })),
  });

  it("sends each order with the version the person saw", () => {
    const two = orders.slice(0, 2);
    expect(readBulk("release", draft(), two)).toEqual({
      ok: true,
      body: {
        orders: [
          { id: "id-0", expectedVersion: 1 },
          { id: "id-1", expectedVersion: 2 },
        ],
      },
    });
    expect(readBulk("hold", draft({ reason: "address_problem" }), two)).toEqual({
      ok: true,
      body: { reason: "address_problem", showToClient: false, orderIds: ["id-0", "id-1"] },
    });
    expect(readBulk("hold", draft(), two)).toEqual({
      ok: false,
      errors: { reason: "Choose a reason." },
    });
    expect(bulkText("hold", 1)).toMatchObject({ title: "Hold 1 order", submit: "Hold order" });
    expect(bulkText("release", 2)).toMatchObject({
      title: "Release 2 orders",
      submit: "Release orders",
    });
  });

  it("the counts first, then one line per reason, in Ayaz's words", () => {
    expect(bulkOutcome("hold", answer({}), orders)).toEqual({
      headline: "50 held",
      reasons: [],
      canRetry: false,
      leftIds: [],
    });
    const mixed = bulkOutcome(
      "release",
      answer({
        3: "NOT_FOUND",
        4: "ORDER_VERSION_CONFLICT",
        5: "ORDER_CANCELLATION_PENDING",
        6: "ILLEGAL_TRANSITION",
        7: "ORDER_VERSION_CONFLICT",
      }),
      orders,
    );
    expect(mixed).toEqual({
      headline: "45 released, 5 could not be released",
      reasons: [
        {
          text: "Cancellation requested: confirm or decline it in the order",
          numbers: ["PS-5"],
        },
        { text: "Changed since the list was loaded", numbers: ["PS-4", "PS-7"] },
        { text: "Its status does not allow it", numbers: ["PS-6"] },
        { text: "No longer available", numbers: ["PS-3"] },
      ],
      canRetry: false,
      leftIds: [],
    });
  });

  it("our own faults are one line, and what was not tried can be tried again", () => {
    const codes: Record<number, Code> = {
      1: "ORDER_REQUEST_KEY_CONFLICT",
      45: "INTERNAL_ERROR",
      46: "INTERNAL_ERROR",
      47: "INTERNAL_ERROR",
    };
    const once = bulkOutcome("hold", answer(codes), orders);
    expect(once).toMatchObject({
      headline: "46 held, 4 could not be held",
      reasons: [
        {
          text: "Something went wrong on our side",
          numbers: ["PS-1", "PS-45", "PS-46", "PS-47"],
        },
      ],
      canRetry: false,
      leftIds: ["id-45", "id-46", "id-47"],
    });
    const stopped = bulkOutcome(
      "hold",
      answer({ ...codes, 48: "NOT_TRIED", 49: "NOT_TRIED" }),
      orders,
    );
    expect(stopped.canRetry).toBe(true);
    expect(stopped.reasons.at(-1)).toEqual({
      text: "Not tried: we stopped after 3 errors in a row",
      numbers: ["PS-48", "PS-49"],
    });
    expect(stopped.leftIds).toEqual(["id-45", "id-46", "id-47", "id-48", "id-49"]);
  });
});
