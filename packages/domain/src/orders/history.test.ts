import { describe, expect, it } from "vitest";
import { describeOrderEvent, type OrderHistoryEvent } from "./history";
import { HOLD_REASON_LABELS, HOLD_REASONS } from "./holds";
import {
  ORDER_COMMANDS,
  ORDER_PARTS,
  ORDER_SOURCE_LABELS,
  ORDER_SOURCES,
  ORDER_STATUSES,
  READINESS_BLOCKERS,
  RECHECK_CAUSES,
  STOCK_STATE_LABELS,
  STOCK_STATES,
} from "./statuses";

const say = (over: Partial<OrderHistoryEvent>, audience: "staff" | "client" = "staff") =>
  describeOrderEvent(
    {
      command: "recheck",
      cause: null,
      fromStatus: "NEW",
      toStatus: "NEW",
      reasonCode: null,
      blockers: [],
      changedParts: [],
      source: "manual",
      ...over,
    },
    audience,
  );
const both = (over: Partial<OrderHistoryEvent>) => [say(over), say(over, "client")];

describe("an order's history in words (spec 0018 AC-16, AC-17)", () => {
  it("AC-1: sources and stock states have exactly one label each", () => {
    expect(Object.keys(ORDER_SOURCE_LABELS).sort()).toEqual([...ORDER_SOURCES].sort());
    expect(Object.keys(STOCK_STATE_LABELS).sort()).toEqual([...STOCK_STATES].sort());
  });

  it("says each line of the table, for staff and for a client", () => {
    expect(both({ command: "import", fromStatus: null })).toEqual([
      "Order received (Manual entry).",
      "Order received.",
    ]);
    const ready = { toStatus: "READY_TO_SHIP" } as const;
    expect(both({ ...ready, command: "stock_reserved" })).toEqual([
      "Stock reserved. Ready to ship.",
      "Ready to ship.",
    ]);
    expect(both({ ...ready, cause: "payment" })).toEqual([
      "All checks passed. Ready to ship.",
      "Ready to ship.",
    ]);
    expect(both({ command: "stock_short", toStatus: "AWAITING_STOCK" })).toEqual([
      "Not enough stock. Awaiting stock.",
      "Awaiting stock.",
    ]);
    expect(
      both({
        cause: "edited",
        fromStatus: "READY_TO_SHIP",
        blockers: ["client_inactive", "address_incomplete"],
      }),
    ).toEqual([
      "Order updated. Moved back to New. Can't ship yet: Client not active, Address incomplete.",
      "Back to New. Can't ship yet: Client not active, Address incomplete.",
    ]);
    const hold = { command: "hold", toStatus: "ON_HOLD" } as const;
    expect(both({ ...hold, reasonCode: "stock_problem" })).toEqual([
      "Put on hold: Stock problem.",
      "On hold: Stock problem.",
    ]);
    for (const fromStatus of ["NEW", "ON_HOLD"] as const) {
      expect(both({ ...hold, fromStatus, reasonCode: "cancellation_requested" })).toEqual([
        "Cancellation requested.",
        "Cancellation requested.",
      ]);
    }
    const release = { command: "release", fromStatus: "ON_HOLD" } as const;
    expect(both({ ...release, ...ready })).toEqual([
      "Released from hold. Ready to ship.",
      "Released from hold. Ready to ship.",
    ]);
    expect(both({ ...release, blockers: ["stock_pending"] })).toEqual([
      "Released from hold. New. Can't ship yet: Waiting for stock check.",
      "Released from hold. New.",
    ]);
    expect(both({ command: "cancel", toStatus: "CANCELLED" })).toEqual([
      "Cancelled.",
      "Cancelled.",
    ]);
    expect(say({ cause: "client_change", blockers: ["unpaid"] })).toBe(
      "Checked again (client status changed). Can't ship yet: Not paid on the store.",
    );
    expect(say({ command: "stock_reserved" })).toBe("Stock reserved.");
    expect(say({ command: "stock_short" })).toBe("Not enough stock.");
    expect(both({ command: "claim", fromStatus: "READY_TO_SHIP", toStatus: "PROCESSING" })).toEqual(
      ["Ready to ship to Processing.", "Processing."],
    );
  });

  it("tells staff that the order was updated, then the result; a client reads as before (spec 0019 AC-10)", () => {
    const edited = { cause: "edited" } as const;
    expect(both({ ...edited, toStatus: "READY_TO_SHIP" })).toEqual([
      "Order updated. All checks passed. Ready to ship.",
      "Ready to ship.",
    ]);
    expect(both({ ...edited, toStatus: "AWAITING_STOCK" })).toEqual([
      "Order updated. Not enough stock. Awaiting stock.",
      "Awaiting stock.",
    ]);
    expect(both({ ...edited, blockers: ["sku_unmapped"] })).toEqual([
      "Order updated. Can't ship yet: Product not matched.",
      "Checked again (order edited). Can't ship yet: Product not matched.",
    ]);
    const held = { fromStatus: "ON_HOLD", toStatus: "ON_HOLD" } as const;
    expect(both({ ...edited, ...held })).toEqual([
      "Order updated. Nothing is failing.",
      "Checked again (order edited). Nothing is failing.",
    ]);
  });

  it("names what an edit changed, for staff and for a client (spec 0028 AC-5)", () => {
    const address = { cause: "edited", changedParts: ["address"] } as const;
    const lines = { cause: "edited", changedParts: ["lines"] } as const;
    const ready = { fromStatus: "READY_TO_SHIP", toStatus: "READY_TO_SHIP" } as const;
    expect(both({ ...address, ...ready })).toEqual(["Address changed.", "Address changed."]);
    expect(both({ ...lines, ...ready, changedParts: ORDER_PARTS })).toEqual([
      "Address and items changed.",
      "Address and items changed.",
    ]);
    expect(both({ ...address, toStatus: "READY_TO_SHIP" })).toEqual([
      "Address changed. All checks passed. Ready to ship.",
      "Address changed. Ready to ship.",
    ]);
    expect(
      both({ ...lines, fromStatus: "READY_TO_SHIP", toStatus: "NEW", blockers: ["stock_pending"] }),
    ).toEqual([
      "Items changed. Moved back to New. Can't ship yet: Waiting for stock check.",
      "Items changed. Back to New. Can't ship yet: Waiting for stock check.",
    ]);
    // Where nothing moved, only staff read which checks still fail.
    expect(both({ ...lines, blockers: ["sku_unmapped"] })).toEqual([
      "Items changed. Can't ship yet: Product not matched.",
      "Items changed.",
    ]);
  });

  it("names every hold reason with the label staff see, for a client too", () => {
    for (const reasonCode of HOLD_REASONS.filter((r) => r !== "cancellation_requested")) {
      expect(say({ command: "hold", toStatus: "ON_HOLD", reasonCode }, "client")).toBe(
        `On hold: ${HOLD_REASON_LABELS[reasonCode]}.`,
      );
    }
  });

  it("never holds a code, for any command, move, cause, reason or audience", () => {
    for (const command of ORDER_COMMANDS) {
      for (const toStatus of ORDER_STATUSES) {
        for (const fromStatus of ["NEW", toStatus] as const) {
          for (const cause of command === "recheck" ? RECHECK_CAUSES : [null]) {
            for (const reasonCode of command === "hold" ? HOLD_REASONS : [null]) {
              for (const audience of ["staff", "client"] as const) {
                const text = say(
                  {
                    command,
                    cause,
                    fromStatus,
                    toStatus,
                    reasonCode,
                    blockers: READINESS_BLOCKERS,
                  },
                  audience,
                );
                expect(text).toMatch(/^[A-Z].*\.$/);
                expect(text).not.toMatch(/_|\b[A-Z]{2,}\b/);
              }
            }
          }
        }
      }
    }
  });
});
