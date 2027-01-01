import { describe, expect, it } from "vitest";
import { applyPackage, type ApplySource, type ApplyTarget } from "./apply";
import type { Preset } from "./preset";

const preset: Preset = {
  id: "preset-1",
  clientId: null,
  status: "active",
  lengthIn: 10,
  widthIn: 8,
  heightIn: 4,
  tareWeightOz: 2,
};
const source = (over: Partial<ApplySource> = {}): ApplySource => ({
  orderId: "edited",
  itemsSignature: "a:2",
  preset,
  lengthIn: 10,
  widthIn: 8,
  heightIn: 4,
  weightOz: 30,
  weightSource: "typed",
  ...over,
});
const target = (orderId: string, over: Partial<ApplyTarget> = {}): ApplyTarget => ({
  orderId,
  clientId: "client-a",
  itemsSignature: "b:1",
  productsWeightOz: 12.5,
  setBy: null,
  ...over,
});
const box = { presetId: "preset-1", lengthIn: 10, widthIn: 8, heightIn: 4, setBy: "apply" };

describe("applyPackage (AC-11)", () => {
  it("gives every other order the box, and the weight only to the twin", () => {
    const result = applyPackage(
      source(),
      [target("edited"), target("twin", { itemsSignature: "a:2" }), target("other")],
      false,
    );
    expect(result).toEqual({
      changes: [
        { orderId: "twin", ...box, weightOz: 30, weightSource: "typed" },
        { orderId: "other", ...box, weightOz: 14.5, weightSource: "products" },
      ],
      leftAlone: [],
    });
  });

  it("leaves the weight empty where the products' is unknown", () => {
    const { changes } = applyPackage(source(), [target("o", { productsWeightOz: null })], false);
    expect(changes).toEqual([{ orderId: "o", ...box, weightOz: null, weightSource: null }]);
  });

  it("leaves alone an order that can't use the preset, also when hand set ones are replaced", () => {
    const own = source({ preset: { ...preset, clientId: "client-a" } });
    const targets = [target("same"), target("foreign", { clientId: "client-b", setBy: "hand" })];
    for (const replaceHand of [false, true]) {
      const { changes, leftAlone } = applyPackage(own, targets, replaceHand);
      expect(changes.map((c) => c.orderId)).toEqual(["same"]);
      expect(leftAlone).toEqual([{ orderId: "foreign", reason: "preset_not_usable" }]);
    }
  });

  it("gives a typed size to every client, without the preset or its empty weight", () => {
    const typed = source({ heightIn: 5, preset: { ...preset, clientId: "client-a" } });
    const { changes, leftAlone } = applyPackage(
      typed,
      [target("foreign", { clientId: "client-b" })],
      false,
    );
    expect(leftAlone).toEqual([]);
    expect(changes).toEqual([
      {
        orderId: "foreign",
        ...box,
        presetId: null,
        heightIn: 5,
        weightOz: 12.5,
        weightSource: "products",
      },
    ]);
  });
});

describe("applyPackage and packages set by hand (AC-12)", () => {
  const targets = [
    target("by-hand", { setBy: "hand", itemsSignature: "a:2" }),
    target("by-apply", { setBy: "apply" }),
  ];

  it("lists them and leaves them alone", () => {
    const { changes, leftAlone } = applyPackage(source(), targets, false);
    expect(changes.map((c) => c.orderId)).toEqual(["by-apply"]);
    expect(leftAlone).toEqual([{ orderId: "by-hand", reason: "set_by_hand" }]);
  });

  it("replaces them only when told to", () => {
    const { changes, leftAlone } = applyPackage(source(), targets, true);
    expect(changes.map((c) => [c.orderId, c.weightOz])).toEqual([
      ["by-hand", 30],
      ["by-apply", 14.5],
    ]);
    expect(leftAlone).toEqual([]);
  });
});
