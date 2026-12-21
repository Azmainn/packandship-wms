import { formatMoney, formatWeight } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Money from integer cents (USD): right aligned with tabular digits (spec 0008). */
function Money({ cents, className }: { cents: number; className?: string }) {
  return (
    <span data-slot="money" className={cn("inline-block text-right tabular-nums", className)}>
      {formatMoney(cents)}
    </span>
  );
}

/** Weight from decimal ounces, shown in pounds and ounces. */
function Weight({ ounces, className }: { ounces: number; className?: string }) {
  return (
    <span data-slot="weight" className={cn("tabular-nums", className)}>
      {formatWeight(ounces)}
    </span>
  );
}

export { Money, Weight };
