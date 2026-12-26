"use client";

import { type ComponentProps, type ReactNode, useMemo } from "react";
import { ageText, type OrderListItem, placeText, plural } from "@/lib/orders";
import { cn } from "@/lib/utils";
import { DataTable, type DataTableColumn } from "./data-table";
import { Weight } from "./money";
import { ProductPhoto } from "./product-photo";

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
  className = TEXT,
}: {
  first: ReactNode;
  second?: ReactNode;
  className?: string;
}) {
  return (
    // Blocks, not a grid: the cell must stay as wide as its text on a narrow screen.
    <span className="block md:flex md:items-baseline md:gap-2">
      <span className={cn("font-medium", className)}>{first}</span>
      {second ? (
        <span className={cn("text-xs text-muted-foreground", className)}>{second}</span>
      ) : null}
    </span>
  );
}

const ITEM: DataTableColumn<OrderListItem> = {
  id: "item",
  header: "Item",
  cell: ({ firstLine, lineCount, weightOz }) => {
    const more = lineCount > 1 ? `+${lineCount - 1} more` : null;
    return (
      <span className="inline-flex items-center gap-3">
        {/* Left out on a phone, so the order, the item and the address fit side by side. */}
        <span className="hidden md:block">
          <ProductPhoto src={firstLine.sku?.imageUrl ?? null} alt="" />
        </span>
        <span className="block md:flex md:items-baseline md:gap-2">
          <span className="flex gap-1 font-medium">
            <span className={TEXT} title={firstLine.title}>
              {firstLine.title}
            </span>
            {firstLine.quantity > 1 ? (
              <span className="shrink-0 tabular-nums">× {firstLine.quantity}</span>
            ) : null}
          </span>
          {more || weightOz !== null ? (
            // The weight comes last: it is the whole order's, not the first product's.
            <span className="flex gap-2 text-xs text-muted-foreground">
              {more ? <span>{more}</span> : null}
              {weightOz !== null ? <Weight ounces={weightOz} /> : null}
            </span>
          ) : null}
        </span>
      </span>
    );
  },
};

const SHIP_TO: DataTableColumn<OrderListItem> = {
  id: "shipTo",
  header: "Ship to",
  cell: ({ shipTo }) => {
    const place = placeText(shipTo);
    return shipTo.name ? <Parts first={shipTo.name} second={place} /> : <Parts first={place} />;
  },
};

const orderColumn = (now: number): DataTableColumn<OrderListItem> => ({
  id: "order",
  header: "Order",
  cell: (o) => (
    <Parts
      // Short, and never split: a number that breaks at its hyphen reads as two.
      className="block"
      first={o.number}
      second={`${ageText(o.placedAt, now)} · ${plural(o.unitCount, "unit")}`}
    />
  ),
});

const storeColumn = (oneClient: boolean): DataTableColumn<OrderListItem> => ({
  id: "store",
  header: "Store",
  wideOnly: true,
  cell: ({ client, store }) =>
    oneClient ? <Parts first={store.name} /> : <Parts first={client.name} second={store.name} />,
});

/**
 * The orders table (spec 0016 AC-13), newest first, paged by the server. For a caller with
 * one client the client's name would say the same on every row, so it is left out.
 */
export function OrdersTable({
  oneClient,
  now,
  ...props
}: {
  oneClient: boolean;
  /** The browser's clock, for the ages. */
  now: number;
} & Omit<ComponentProps<typeof DataTable<OrderListItem>>, "label" | "columns" | "rowId">) {
  const columns = useMemo(
    () => [orderColumn(now), ITEM, SHIP_TO, storeColumn(oneClient)],
    [now, oneClient],
  );
  return <DataTable label="Orders" columns={columns} rowId={(o) => o.id} {...props} />;
}
