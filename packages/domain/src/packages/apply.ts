import { filledWeightOz, type PackageSetBy, type PackageSize, type WeightSource } from "./package";
import { isPresetUsable, matchesPreset, type Preset } from "./preset";

/** The package of the order being edited, as it stands in the form. */
export interface ApplySource extends PackageSize {
  orderId: string;
  /** The items key of the order: the text of `itemsSignatureText`, or its hash. */
  itemsSignature: string;
  /** The preset the box came from, or null for a typed size. */
  preset: Preset | null;
  weightOz: number | null;
  weightSource: WeightSource | null;
}

/** Another selected order. */
export interface ApplyTarget {
  orderId: string;
  clientId: string;
  /** Made the same way as the source's. */
  itemsSignature: string;
  productsWeightOz: number | null;
  /** How its saved package was set; null when it has none. */
  setBy: PackageSetBy | null;
}

export interface AppliedPackage extends PackageSize {
  orderId: string;
  presetId: string | null;
  weightOz: number | null;
  weightSource: WeightSource | null;
  setBy: "apply";
}

/** `set_by_hand`: "Replace these too" replaces them. `preset_not_usable`: nothing does. */
export type LeftAloneReason = "preset_not_usable" | "set_by_hand";

/**
 * "Apply to selected orders" (AC-11, AC-12). Every other order gets the box. The weight is
 * copied only to an order with the same products and quantities; any other gets its own
 * products plus the empty box, or none until it is typed. An order that can't use the preset
 * is left alone, and so is one that was saved by hand, unless `replaceHand`. Saves nothing.
 */
export function applyPackage(
  source: ApplySource,
  targets: readonly ApplyTarget[],
  replaceHand: boolean,
): { changes: AppliedPackage[]; leftAlone: { orderId: string; reason: LeftAloneReason }[] } {
  const { lengthIn, widthIn, heightIn } = source;
  // A size typed over the preset is a custom size, and has no known empty weight.
  const preset = source.preset && matchesPreset(source, source.preset) ? source.preset : null;
  const changes: AppliedPackage[] = [];
  const leftAlone: { orderId: string; reason: LeftAloneReason }[] = [];

  for (const target of targets) {
    const { orderId } = target;
    if (orderId === source.orderId) continue;
    if (preset && !isPresetUsable(preset, target.clientId)) {
      leftAlone.push({ orderId, reason: "preset_not_usable" });
      continue;
    }
    if (target.setBy === "hand" && !replaceHand) {
      leftAlone.push({ orderId, reason: "set_by_hand" });
      continue;
    }
    const own = filledWeightOz(target.productsWeightOz, preset?.tareWeightOz ?? 0);
    const weight =
      target.itemsSignature === source.itemsSignature
        ? { weightOz: source.weightOz, weightSource: source.weightSource }
        : { weightOz: own, weightSource: own === null ? null : ("products" as const) };
    changes.push({
      orderId,
      presetId: preset?.id ?? null,
      lengthIn,
      widthIn,
      heightIn,
      ...weight,
      setBy: "apply",
    });
  }
  return { changes, leftAlone };
}
