import { describe, expect, it } from "vitest";
import {
  EARLY_ORDER_STATUSES,
  IllegalTransitionError,
  ORDER_SOURCES,
  ORDER_STATUSES,
  type OrderFacts,
  type OrderState,
  readiness,
  READINESS_BLOCKERS,
  type ReadinessBlocker,
  type StockState,
  transition,
} from "./index";

type Facts = OrderFacts & { stockState: StockState };
const ready: Facts = {
  source: "shopify",
  channelPaid: true,
  addressComplete: true,
  allLinesMapped: true,
  clientActive: true,
  shippingOnly: false,
  stockState: "reserved",
};

/** The one fact that makes each gate fail. */
const FAILS: Record<ReadinessBlocker, Partial<Facts>> = {
  unpaid: { channelPaid: false },
  address_incomplete: { addressComplete: false },
  sku_unmapped: { allLinesMapped: false },
  client_inactive: { clientActive: false },
  stock_pending: { stockState: "pending" },
  stock_short: { stockState: "short" },
};

describe("readiness (spec 0013 AC-3)", () => {
  it("no failing gate is Ready to ship", () => {
    expect(readiness(ready, "NEW")).toEqual({ blockers: [], target: "READY_TO_SHIP" });
  });

  it.each(READINESS_BLOCKERS)("%s alone", (gate) => {
    expect(readiness({ ...ready, ...FAILS[gate] }, "NEW")).toEqual({
      blockers: [gate],
      target: gate === "stock_short" ? "AWAITING_STOCK" : "NEW",
    });
  });

  it("every pair fails both gates in the fixed order and stays New", () => {
    for (const [i, a] of READINESS_BLOCKERS.entries()) {
      for (const b of READINESS_BLOCKERS.slice(i + 1)) {
        if (a === "stock_pending" && b === "stock_short") continue; // one stored answer
        expect(readiness({ ...ready, ...FAILS[b], ...FAILS[a] }, "NEW"), `${a} ${b}`).toEqual({
          blockers: [a, b],
          target: "NEW",
        });
      }
    }
  });

  it("gates every channel on payment, also one added later, and never a direct source", () => {
    const unpaid = (source: string) =>
      readiness({ ...ready, source, channelPaid: false }, "NEW").blockers;
    for (const source of ORDER_SOURCES) {
      expect(unpaid(source), source).toEqual(
        source === "manual" || source === "csv" ? [] : ["unpaid"],
      );
    }
    expect(unpaid("etsy")).toEqual(["unpaid"]);
  });

  it("a shipping only client never waits for stock", () => {
    for (const stockState of ["pending", "short", "reserved"] as const) {
      expect(readiness({ ...ready, shippingOnly: true, stockState }, "NEW").target).toBe(
        "READY_TO_SHIP",
      );
    }
  });

  it("AC-4: an inactive client stops New and On hold only", () => {
    const from = (status: (typeof EARLY_ORDER_STATUSES)[number]) =>
      readiness({ ...ready, clientActive: false }, status);
    expect(from("NEW").blockers).toEqual(["client_inactive"]);
    expect(from("ON_HOLD").blockers).toEqual(["client_inactive"]);
    expect(from("AWAITING_STOCK")).toEqual({ blockers: [], target: "READY_TO_SHIP" });
    expect(from("READY_TO_SHIP")).toEqual({ blockers: [], target: "READY_TO_SHIP" });
  });
});

describe("transition: recheck", () => {
  const order = (over: Partial<OrderState>, facts: Partial<OrderFacts> = {}): OrderState => ({
    status: "NEW",
    stockState: "reserved",
    blockers: [],
    facts: { ...ready, ...facts },
    ...over,
  });
  const recheck = { type: "recheck", cause: "client_change" } as const;

  it("moves an early order to what the gates say, and back", () => {
    expect(transition(order({ blockers: ["client_inactive"] }), recheck)).toEqual({
      changed: true,
      status: "READY_TO_SHIP",
      stockState: "reserved",
      blockers: [],
    });
    expect(
      transition(order({ status: "READY_TO_SHIP" }, { addressComplete: false }), recheck),
    ).toMatchObject({ changed: true, status: "NEW", blockers: ["address_incomplete"] });
    expect(
      transition(order({ status: "READY_TO_SHIP", stockState: "short" }), recheck),
    ).toMatchObject({ changed: true, status: "AWAITING_STOCK", blockers: ["stock_short"] });
  });

  it("says so when nothing changed", () => {
    expect(transition(order({ status: "READY_TO_SHIP" }), recheck).changed).toBe(false);
    expect(
      transition(order({ blockers: ["unpaid"] }, { channelPaid: false }), recheck).changed,
    ).toBe(false);
  });

  it("a new reason with the same status is a change", () => {
    expect(
      transition(order({ blockers: ["unpaid"] }, { addressComplete: false }), recheck),
    ).toMatchObject({ changed: true, status: "NEW", blockers: ["address_incomplete"] });
  });

  it("AC-4: a pause moves no order back", () => {
    const paused = { clientActive: false };
    for (const o of [
      order({ status: "READY_TO_SHIP" }, paused),
      order({ status: "AWAITING_STOCK", stockState: "short", blockers: ["stock_short"] }, paused),
    ]) {
      expect(transition(o, recheck)).toMatchObject({ changed: false, status: o.status });
    }
  });

  it("a held order keeps its status and only updates its reasons", () => {
    expect(
      transition(order({ status: "ON_HOLD" }, { clientActive: false }), recheck),
    ).toMatchObject({ changed: true, status: "ON_HOLD", blockers: ["client_inactive"] });
    expect(transition(order({ status: "ON_HOLD" }), recheck).changed).toBe(false);
  });

  it("is refused from every later status", () => {
    const early: readonly string[] = EARLY_ORDER_STATUSES;
    for (const status of ORDER_STATUSES) {
      const run = () => transition(order({ status }), recheck);
      if (early.includes(status)) expect(run, status).not.toThrow();
      else {
        expect(run, status).toThrow(IllegalTransitionError);
        expect(run, status).toThrow(expect.objectContaining({ code: "ILLEGAL_TRANSITION" }));
      }
    }
  });
});
