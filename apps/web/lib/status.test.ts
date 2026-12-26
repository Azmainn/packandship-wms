import { ORDER_STATUSES } from "@pns/domain/browser";
import { CLIENT_STATUSES, STORE_CHANNELS, STORE_STATUSES } from "@pns/shared";
import { describe, expect, it } from "vitest";
import {
  CLIENT_STATUS_DISPLAY,
  ORDER_STATUS_DISPLAY,
  STORE_CHANNEL_LABELS,
  STORE_STATUS_DISPLAY,
  storeStatusDisplay,
  TONES,
} from "./status";

describe("order status table (AC-25)", () => {
  it("labels every status of the domain list, and nothing else", () => {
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

describe("client and store status tables (spec 0009, Screens)", () => {
  it("labels every client status in the database list, and nothing else", () => {
    expect(Object.keys(CLIENT_STATUS_DISPLAY).sort()).toEqual([...CLIENT_STATUSES].sort());
  });

  it("labels every store status in the database list, and nothing else", () => {
    expect(Object.keys(STORE_STATUS_DISPLAY).sort()).toEqual([...STORE_STATUSES].sort());
  });

  it("names every store channel, and nothing else", () => {
    expect(Object.keys(STORE_CHANNEL_LABELS).sort()).toEqual([...STORE_CHANNELS].sort());
    expect(STORE_CHANNEL_LABELS.manual).toBe("Manual and CSV");
    expect(STORE_CHANNEL_LABELS.shopify).toBe("Shopify");
  });

  it("a store that never synced is not connected yet; only a lost connection is red", () => {
    const at = "2026-12-26T10:00:00.000Z";
    const of = (status: (typeof STORE_STATUSES)[number], lastSyncedAt: string | null) =>
      storeStatusDisplay({ status, lastSyncedAt });
    expect(of("disconnected", null)).toEqual({ label: "Not connected", tone: "grey" });
    expect(of("disconnected", at)).toEqual({ label: "Disconnected", tone: "red" });
    for (const status of ["active", "paused", "archived"] as const) {
      for (const synced of [null, at]) {
        expect(of(status, synced)).toEqual(STORE_STATUS_DISPLAY[status]);
      }
    }
  });

  it("matches the spec's tones", () => {
    expect(CLIENT_STATUS_DISPLAY).toEqual({
      onboarding: { label: "Onboarding", tone: "grey" },
      active: { label: "Active", tone: "green" },
      paused: { label: "Paused", tone: "amber" },
      archived: { label: "Archived", tone: "grey" },
    });
    expect(STORE_STATUS_DISPLAY).toEqual({
      active: { label: "Active", tone: "green" },
      paused: { label: "Paused", tone: "amber" },
      disconnected: { label: "Disconnected", tone: "red" },
      archived: { label: "Archived", tone: "grey" },
    });
  });
});
