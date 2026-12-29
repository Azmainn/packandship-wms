"use client";

import { HOLD_REASON_LABELS, isHoldOverdue } from "@pns/domain/browser";
import { type ComponentProps, type ReactNode, useMemo } from "react";
import {
  ADDRESS_UNREADABLE,
  ageText,
  NO_ADDRESS,
  NOT_IN_CATALOG,
  type OrderListItem,
  SHOWN_IN_PART,
  type OrderTab,
  placeText,
  plural,
  reasonsOf,
} from "@/lib/orders";
import { latestNoteText } from "@/lib/order-detail";
import { Tag } from "@/components/ui/tag";
import { cn } from "@/lib/utils";
import { DataTable, type DataTableColumn } from "./data-table";
import { Weight } from "./money";
import { ProductPhoto } from "./product-photo";
import { OrderStatusPill } from "./status-pill";

/**
 * On a phone a long text goes on to a second line, so the table fits the screen and little is
 * cut; from 768 px up it is one line, cut at the end.
 */
const TEXT =
  "line-clamp-2 max-w-28 whitespace-normal wrap-anywhere md:block md:max-w-60 md:truncate";

/** A cell's two parts: side by side, and on a phone the second under the first. */
function Parts({
  first,
  second,
  stacked = false,
}: {
  first: ReactNode;
  second?: ReactNode;
  /** The second under the first at every width. */
  stacked?: boolean;
}) {
  return (
    // Blocks, not a grid: the cell must stay as wide as its text on a narrow screen.
    <span className={cn("block", !stacked && "md:flex md:items-baseline md:gap-2")}>
      <span className={cn("font-medium", TEXT)}>{first}</span>
      {second ? <span className={cn("text-xs text-muted-foreground", TEXT)}>{second}</span> : null}
    </span>
  );
}

const ITEM: DataTableColumn<OrderListItem> = {
  id: "item",
  header: "Item",
  cell: ({ firstLine, lineCount, weightOz }) => {
    const more = lineCount > 1 ? `+${lineCount - 1} more` : null;
    const described = lineCount > 0 && firstLine.sku === null;
    return (
      <span className="inline-flex items-center gap-3">
        {/* Left out on a phone, so the order, the item and the address fit side by side. */}
        <span className="hidden md:block">
          <ProductPhoto src={firstLine.sku?.imageUrl ?? null} alt="" />
        </span>
        <span className="block md:flex md:items-baseline md:gap-2">
          {/* On a phone the whole name wraps and the quantity follows its last word (Ayaz, 26 Dec
              2026); from 768 px up the name is one line, cut at the end, with the quantity beside it. */}
          <span className="block max-w-28 font-medium whitespace-normal wrap-anywhere md:flex md:max-w-none md:gap-1">
            <span className="md:max-w-60 md:truncate" title={firstLine.title}>
              {firstLine.title}
            </span>{" "}
            {firstLine.quantity > 1 ? (
              <span className="whitespace-nowrap tabular-nums md:shrink-0">
                × {firstLine.quantity}
              </span>
            ) : null}
          </span>
          {described || more || weightOz !== null ? (
            // The weight comes last: it is the whole order's, not the first product's.
            <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
              {described ? <Tag>{NOT_IN_CATALOG}</Tag> : null}
              {more ? <span>{more}</span> : null}
              {weightOz !== null ? <Weight ounces={weightOz} /> : null}
            </span>
          ) : null}
        </span>
      </span>
    );
  },
};

const shipToColumn = (masked: boolean): DataTableColumn<OrderListItem> => ({
  id: "shipTo",
  header: "Ship to",
  cell: ({ shipTo }) => {
    if (shipTo.unreadable) return <span>{ADDRESS_UNREADABLE}</span>;
    const place = placeText(shipTo);
    if (!shipTo.name && !place) {
      return <span className="text-muted-foreground">{NO_ADDRESS}</span>;
    }
    return (
      <>
        {shipTo.name ? <Parts first={shipTo.name} second={place} /> : <Parts first={place} />}
        {masked ? (
          <span className="block text-xs text-muted-foreground">{SHOWN_IN_PART}</span>
        ) : null}
      </>
    );
  },
});

/** On a phone the address column is left out on some tabs, and this must not go unseen. */
function UnreadableOnPhone({ shipTo }: Pick<OrderListItem, "shipTo">) {
  return shipTo.unreadable ? (
    <span className="block text-xs md:hidden">{ADDRESS_UNREADABLE}</span>
  ) : null;
}

/**
 * Why an order is on hold, and under it since when and by whom (spec 0023 AC-9). The server names
 * a person as the reader may see one: a client reads the organization.
 */
const holdColumn = (now: number): DataTableColumn<OrderListItem> => ({
  id: "hold",
  header: "Hold",
  cell: ({ hold, shipTo }) => (
    <>
      {hold ? (
        // On a phone the mark goes under the text, so it takes no width from the item.
        <span className="grid gap-1 md:flex md:items-center md:gap-2">
          <Parts
            stacked
            first={HOLD_REASON_LABELS[hold.reason]}
            second={`${ageText(hold.heldAt, now)} · ${hold.by.name ?? "System"}`}
          />
          {isHoldOverdue(new Date(hold.heldAt), new Date(now)) ? <Tag>Overdue</Tag> : null}
        </span>
      ) : null}
      <UnreadableOnPhone shipTo={shipTo} />
    </>
  ),
});

/** The status, and under it why the order waits; on a phone a long reason wraps. */
const STATUS: DataTableColumn<OrderListItem> = {
  id: "status",
  header: "Status",
  cell: ({ status, blockers, shipTo }) => {
    const reasons = reasonsOf({ status, blockers });
    return (
      <span className="block">
        <OrderStatusPill status={status} />
        {reasons ? (
          <span
            className="block max-w-28 text-xs whitespace-normal text-muted-foreground md:max-w-none md:whitespace-nowrap"
            title={reasons.all}
          >
            {reasons.short}
          </span>
        ) : null}
        <UnreadableOnPhone shipTo={shipTo} />
      </span>
    );
  },
};

const orderColumn = (now: number): DataTableColumn<OrderListItem> => ({
  id: "order",
  header: "Order",
  cell: (o) => {
    const note = latestNoteText(o.latestNote);
    return (
      <span className="block">
        <Parts
          // A number that breaks at its hyphen reads as two, so it never does.
          first={<span className="whitespace-nowrap">{o.number}</span>}
          second={`${ageText(o.placedAt, now)} · ${plural(o.unitCount, "unit")}`}
        />
        {note ? (
          // One line at every width. On a phone it takes the width the number has, so no column
          // is cut off; the whole note is in the drawer.
          <span
            className="block w-0 min-w-full truncate text-xs text-muted-foreground md:w-auto md:max-w-44 md:min-w-0"
            title={note}
          >
            {note}
          </span>
        ) : null}
      </span>
    );
  },
});

const storeColumn = (oneClient: boolean, stacked = false): DataTableColumn<OrderListItem> => ({
  id: "store",
  header: "Store",
  wideOnly: true,
  cell: ({ client, store }) =>
    oneClient ? (
      <Parts first={store.name} />
    ) : (
      <Parts first={client.name} second={store.name} stacked={stacked} />
    ),
});

/**
 * The orders table (specs 0016 and 0020), paged by the server in the tab's order. For a caller
 * with one client the client's name would say the same on every row, so it is left out. All
 * orders adds the status and On hold the hold; there the store takes two lines too, so that all
 * five columns fit beside the sidebar, and on a phone the address is left out: it is one tap
 * away in the drawer. The latest note goes under the number (spec 0018 AC-22), with no colour or
 * mark.
 */
export function OrdersTable({
  tab,
  oneClient,
  masked,
  now,
  ...props
}: {
  tab: OrderTab;
  oneClient: boolean;
  /** This person sees customer details in part only. */
  masked: boolean;
  /** The browser's clock, for the ages. */
  now: number;
} & Omit<ComponentProps<typeof DataTable<OrderListItem>>, "label" | "columns" | "rowId">) {
  const columns = useMemo(() => {
    const extra = tab === "all" ? STATUS : tab === "hold" ? holdColumn(now) : null;
    return extra
      ? [
          orderColumn(now),
          extra,
          ITEM,
          { ...shipToColumn(masked), wideOnly: true },
          storeColumn(oneClient, true),
        ]
      : [orderColumn(now), ITEM, shipToColumn(masked), storeColumn(oneClient)];
  }, [tab, now, oneClient, masked]);
  return <DataTable label="Orders" columns={columns} rowId={(o) => o.id} {...props} />;
}
