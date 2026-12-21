import { Tag } from "@/components/ui/tag";
import { type OrderStatus, orderStatusDisplay, type Tone } from "@/lib/status";
import { cn } from "@/lib/utils";

const DOT: Record<Tone, string> = {
  grey: "bg-tone-grey",
  blue: "bg-tone-blue",
  green: "bg-tone-green",
  amber: "bg-tone-amber",
  red: "bg-tone-red",
};

/** A neutral pill with one coloured dot and a label (spec 0008, AC-25). */
function StatusPill({ label, tone, className }: { label: string; tone: Tone; className?: string }) {
  return (
    <Tag data-slot="status-pill" data-tone={tone} className={cn("gap-2", className)}>
      <span aria-hidden className={cn("size-2 shrink-0 rounded-full", DOT[tone])} />
      {label}
    </Tag>
  );
}

/** The order status pill, label and tone from `lib/status.ts`. */
function OrderStatusPill({ status, className }: { status: OrderStatus; className?: string }) {
  const { label, tone } = orderStatusDisplay(status);
  return <StatusPill label={label} tone={tone} {...(className ? { className } : {})} />;
}

export { OrderStatusPill, StatusPill };
