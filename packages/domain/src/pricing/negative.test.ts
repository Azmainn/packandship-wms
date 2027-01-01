import { expect, it, vi } from "vitest";
import { priceQuote } from ".";

// The schemas already refuse every negative number, so only a fault in the math itself can
// reach the engine's own check (spec 0029 AC-9). This makes one.
vi.mock("./layer", () => ({
  layerMarkup: () => ({ percentPartCents: -1, markupCents: -1, minApplied: false }),
}));

it("refuses a negative markup even when the math gave one", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const grids = [
    {
      service: "test_ground",
      minMarkupCents: 0,
      zoneColumns: [["1"]],
      otherZones: false,
      weightBands: [{ upToOz: null }],
      cells: [[{ percentBp: 0, flatCents: 0 }]],
    },
  ];
  const plan = { planId: id, versionId: id, versionNo: 1, grids };
  const sizes = { lengthIn: null, widthIn: null, heightIn: null };
  const input = {
    service: "test_ground",
    carrierCostCents: 1000,
    zone: "1",
    zoneSource: "carrier" as const,
    weight: { carrierBillableOz: "1", packageOz: "1", ...sizes },
    weightRules: null,
    threePl: { client: null, default: plan },
  };
  const org = { ...plan, percentBase: "platform_price" as const };
  expect(priceQuote({ ...input, platform: { kind: "grid", org, override: null } })).toEqual({
    ok: false,
    reason: "INVALID_RULE",
  });
  expect(priceQuote({ ...input, platform: { kind: "house_exempt" } })).toEqual({
    ok: false,
    reason: "INVALID_RULE",
  });
});
