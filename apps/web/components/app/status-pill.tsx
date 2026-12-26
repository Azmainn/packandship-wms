import { Tag } from "@/components/ui/tag";
import {
  CLIENT_STATUS_DISPLAY,
  type ClientStatus,
  ORDER_STATUS_DISPLAY,
  type OrderStatus,
  type StoreStatus,
  storeStatusDisplay,
  type Tone,
} from "@/lib/status";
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
  const { label, tone } = ORDER_STATUS_DISPLAY[status];
  return <StatusPill label={label} tone={tone} {...(className ? { className } : {})} />;
}

/** A client's status (spec 0009), label and tone from `lib/status.ts`. */
function ClientStatusPill({ status }: { status: ClientStatus }) {
  const { label, tone } = CLIENT_STATUS_DISPLAY[status];
  return <StatusPill label={label} tone={tone} />;
}

/** A store's status (specs 0009 and 0015), label and tone from `lib/status.ts`. */
function StoreStatusPill({
  store,
}: {
  store: { status: StoreStatus; lastSyncedAt: string | null };
}) {
  const { label, tone } = storeStatusDisplay(store);
  return <StatusPill label={label} tone={tone} />;
}

export { ClientStatusPill, OrderStatusPill, StatusPill, StoreStatusPill };
