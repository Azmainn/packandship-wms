import { describe, expect, it } from "vitest";
import {
  anyActive,
  defaults,
  type FilterDef,
  isActive,
  moreActiveCount,
  TIME_RANGES,
} from "./filters";

const f = (
  id: string,
  primary: boolean,
  value: FilterDef["value"],
  def: FilterDef["defaultValue"],
): FilterDef => ({
  id,
  label: id,
  primary,
  value,
  defaultValue: def,
});

describe("filters (AC-9)", () => {
  it("is active when the value differs from its default", () => {
    expect(isActive(f("a", true, "x", "x"))).toBe(false);
    expect(isActive(f("a", true, "y", "x"))).toBe(true);
    expect(isActive(f("a", true, ["b", "a"], ["a", "b"]))).toBe(false);
    expect(isActive(f("a", true, ["a"], ["a", "b"]))).toBe(true);
    expect(isActive(f("a", true, ["a", "c"], ["a", "b"]))).toBe(true);
    expect(isActive(f("a", true, ["x", "x"], ["x", "y"]))).toBe(true);
  });

  it("counts only the active filters behind More filters", () => {
    const list = [
      f("p", true, "y", "x"),
      f("s1", false, "y", "x"),
      f("s2", false, "x", "x"),
      f("s3", false, [], ["a"]),
    ];
    expect(moreActiveCount(list)).toBe(2);
    expect(anyActive(list)).toBe(true);
    expect(anyActive([f("p", true, "x", "x")])).toBe(false);
  });

  it("Clear all gives every default", () => {
    expect(defaults([f("p", true, "y", "x"), f("s", false, ["a"], [])])).toEqual({ p: "x", s: [] });
  });

  it("offers the five time ranges in order", () => {
    expect(TIME_RANGES.map((t) => t.label)).toEqual([
      "Today",
      "Week",
      "Month",
      "Quarter",
      "Lifetime",
    ]);
  });
});
