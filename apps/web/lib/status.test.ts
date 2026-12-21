import { schema } from "@pns/db";
import { describe, expect, it } from "vitest";
import { ORDER_STATUS_DISPLAY, TONES } from "./status";

const { ORDER_STATUSES } = schema;

describe("order status table (AC-25)", () => {
  it("labels every status in the database list, and nothing else", () => {
    expect(Object.keys(ORDER_STATUS_DISPLAY).sort()).toEqual([...ORDER_STATUSES].sort());
  });

  it("gives every status a non-empty label and one of the five tones", () => {
    for (const status of ORDER_STATUSES) {
      const d = ORDER_STATUS_DISPLAY[status];
      expect(d.label.trim(), status).not.toBe("");
      expect(TONES, status).toContain(d.tone);
    }
  });

  it("matches the spec table", () => {
    expect(ORDER_STATUS_DISPLAY.READY_TO_SHIP).toEqual({ label: "Ready to ship", tone: "blue" });
    expect(ORDER_STATUS_DISPLAY.SHIPPED).toEqual({ label: "Shipped", tone: "green" });
    expect(ORDER_STATUS_DISPLAY.ON_HOLD).toEqual({ label: "On hold", tone: "amber" });
    expect(ORDER_STATUS_DISPLAY.CANCELLED).toEqual({ label: "Cancelled", tone: "grey" });
  });

  it("keeps red for failures, not order statuses", () => {
    expect(Object.values(ORDER_STATUS_DISPLAY).map((d) => d.tone)).not.toContain("red");
  });
});
