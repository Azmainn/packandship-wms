import { describe, expect, it } from "vitest";
import {
  ADDRESS_PROBLEMS,
  DIRECT_ORDER_SOURCES,
  EARLY_ORDER_STATUSES,
  HOLD_REASON_LABELS,
  HOLD_REASONS,
  isDirectOrderSource,
  OPEN_ORDER_STATUSES,
  ORDER_COMMANDS,
  ORDER_PARTS,
  ORDER_SOURCES,
  ORDER_STATUS_LABELS,
  ORDER_STATUSES,
  READINESS_BLOCKER_LABELS,
  READINESS_BLOCKERS,
  RECHECK_CAUSES,
  STOCK_STATES,
} from "./index";

describe("order lists (spec 0013 AC-1)", () => {
  it("open is every status except shipped, delivered and cancelled", () => {
    const closed = ["SHIPPED", "DELIVERED", "CANCELLED"];
    expect([...OPEN_ORDER_STATUSES].sort()).toEqual(
      ORDER_STATUSES.filter((s) => !closed.includes(s)).sort(),
    );
    expect(OPEN_ORDER_STATUSES).toHaveLength(7);
  });

  it("holds the values of the spec", () => {
    expect(ORDER_STATUSES).toHaveLength(10);
    expect(EARLY_ORDER_STATUSES).toEqual(["NEW", "AWAITING_STOCK", "READY_TO_SHIP", "ON_HOLD"]);
    expect(DIRECT_ORDER_SOURCES).toEqual(["manual", "csv"]);
    expect(STOCK_STATES).toEqual(["pending", "reserved", "short"]);
    expect(ORDER_COMMANDS).toHaveLength(12);
    expect(ADDRESS_PROBLEMS).toHaveLength(9);
    expect(ORDER_PARTS).toEqual(["address", "lines"]);
    expect(RECHECK_CAUSES).toEqual([
      "imported",
      "edited",
      "sku_mapping",
      "payment",
      "client_change",
      "store_change",
    ]);
  });

  it("names every status, hold reason and blocker, and nothing else", () => {
    expect(Object.keys(ORDER_STATUS_LABELS).sort()).toEqual([...ORDER_STATUSES].sort());
    expect(HOLD_REASON_LABELS).toEqual({
      address_problem: "Address problem",
      customer_request: "Customer request",
      cancellation_requested: "Cancellation requested",
      payment_or_fraud_check: "Payment or fraud check",
      stock_problem: "Stock problem",
      client_instruction: "Client instruction",
      other: "Other",
    });
    expect(Object.keys(HOLD_REASON_LABELS)).toEqual([...HOLD_REASONS]);
    expect(READINESS_BLOCKER_LABELS).toEqual({
      outside_area: "Outside our area",
      unpaid: "Not paid on the store",
      channel_hold: "On hold in the store",
      address_incomplete: "Address incomplete",
      sku_unmapped: "Product not matched",
      client_inactive: "Client not active",
      stock_pending: "Waiting for stock check",
      stock_short: "Not enough stock",
    });
    expect(Object.keys(READINESS_BLOCKER_LABELS)).toEqual([...READINESS_BLOCKERS]);
  });

  it("a source that is not listed as direct is a sales channel, also one added later", () => {
    expect(ORDER_SOURCES.filter(isDirectOrderSource)).toEqual(["csv", "manual"]);
    expect(isDirectOrderSource("etsy")).toBe(false);
  });
});
