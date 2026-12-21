import { describe, expect, it } from "vitest";
import { showcaseVisible } from "./showcase";

describe("showcaseVisible (AC-20)", () => {
  it("hides the showcase in production only", () => {
    expect(showcaseVisible("production")).toBe(false);
    expect(showcaseVisible("staging")).toBe(true);
    expect(showcaseVisible("development")).toBe(true);
  });
});
