import { describe, expect, it } from "vitest";
import { HOLD_OVERDUE_HOURS, isHoldOverdue } from "./holds";

describe("isHoldOverdue (spec 0023 AC-9)", () => {
  const now = new Date("2026-12-29T12:00:00.000Z");
  const heldFor = (ms: number) => isHoldOverdue(new Date(now.getTime() - ms), now);
  const limit = HOLD_OVERDUE_HOURS * 60 * 60 * 1000;

  it("is true only when the hold is more than 24 hours old", () => {
    expect(HOLD_OVERDUE_HOURS).toBe(24);
    expect(heldFor(0)).toBe(false);
    expect(heldFor(limit)).toBe(false);
    expect(heldFor(limit + 1)).toBe(true);
  });

  it("a server clock a little ahead of this one is not overdue", () => {
    expect(heldFor(-60_000)).toBe(false);
  });
});
