import { describe, expect, it } from "vitest";
import { availableUnits, planReservation } from "./reservation";

describe("availableUnits (spec 0021 AC-7)", () => {
  it.each([
    [40, 3, 0, 37],
    [10, 2, 3, 5],
    [5, 0, 5, 0], // all of it is held back
    [3, 5, 0, 0], // a correction left less than was promised
    [0, 0, 4, 0],
  ])("%i on hand, %i reserved, %i held back: %i", (onHand, reserved, safety, left) => {
    expect(availableUnits(onHand, reserved, safety)).toBe(left);
  });
});

describe("planReservation (spec 0021 AC-6)", () => {
  const plan = (lines: [string, number][], available: [string, number][]) =>
    planReservation(
      lines.map(([skuId, quantity]) => ({ skuId, quantity })),
      new Map(available),
    );

  it("fits when every product has enough, down to the last unit", () => {
    expect(
      plan(
        [
          ["x", 5],
          ["y", 1],
        ],
        [
          ["x", 5],
          ["y", 9],
        ],
      ),
    ).toEqual({
      fits: true,
      needed: new Map([
        ["x", 5],
        ["y", 1],
      ]),
    });
  });

  it("one missing product, or one that nothing is known about, refuses the whole order", () => {
    expect(
      plan(
        [
          ["x", 1],
          ["y", 1],
        ],
        [
          ["x", 5],
          ["y", 0],
        ],
      ).fits,
    ).toBe(false);
    expect(plan([["z", 1]], [["x", 5]]).fits).toBe(false);
    expect(plan([["x", 8]], [["x", 5]]).fits).toBe(false);
  });

  it("adds up a product that is on several lines", () => {
    const lines: [string, number][] = [
      ["x", 3],
      ["y", 1],
      ["x", 3],
    ];
    const got = plan(lines, [
      ["x", 5],
      ["y", 1],
    ]);
    expect(got.fits).toBe(false);
    expect(got.needed.get("x")).toBe(6);
    expect(
      plan(lines, [
        ["x", 6],
        ["y", 1],
      ]).fits,
    ).toBe(true);
  });

  it("an order without lines gets nothing", () => {
    expect(plan([], []).fits).toBe(false);
  });
});
