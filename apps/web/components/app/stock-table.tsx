"use client";

import type { ComponentProps, ReactNode } from "react";
import { formatCount, type StockItem } from "@/lib/stock";
import { DataTable, type DataTableColumn } from "./data-table";
import { ProductPhoto } from "./product-photo";

/** A product as a list names it: the photo, the name, and a second line under it. */
export function StockProduct({ sku, second }: { sku: StockItem["sku"]; second: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-3">
      <ProductPhoto src={sku.imageUrl} alt="" />
      {/* Blocks, not a grid: the cell must stay as wide as its text on a narrow screen. */}
      <span className="block max-w-44 md:max-w-80">
        <span className="block truncate font-medium">{sku.name}</span>
        {second}
      </span>
    </span>
  );
}

const PRODUCT: DataTableColumn<StockItem> = {
  id: "product",
  header: "Product",
  cell: (i) => (
    <StockProduct
      sku={i.sku}
      second={
        // On a phone the other columns are off to the side, so what the page is for comes
        // along here. The number never gives way to a long code.
        <span className="flex gap-1 text-xs text-muted-foreground md:hidden">
          <span className="truncate">{i.sku.sku}</span>
          <span className="shrink-0 tabular-nums">
            · {i.counted ? `${formatCount(i.onHand)} on hand` : "Not counted"}
          </span>
        </span>
      }
    />
  ),
};
const SKU: DataTableColumn<StockItem> = {
  id: "sku",
  header: "SKU",
  cell: (i) => <span className="block max-w-60 truncate">{i.sku.sku}</span>,
};
const CLIENT: DataTableColumn<StockItem> = {
  id: "client",
  header: "Client",
  cell: (i) => <span className="block max-w-60 truncate">{i.client.name}</span>,
};
const ON_HAND: DataTableColumn<StockItem> = {
  id: "on-hand",
  header: "On hand",
  align: "end",
  cell: (i) =>
    i.counted ? formatCount(i.onHand) : <span className="text-muted-foreground">Not counted</span>,
};

const COLUMNS = [PRODUCT, SKU, CLIENT, ON_HAND];
const COLUMNS_ONE_CLIENT = [PRODUCT, SKU, ON_HAND];

/**
 * On hand per product (spec 0017 AC-21), newest product first, paged by the server. With one
 * client on screen the Client column would say the same on every row, so it is left out.
 */
export function StockTable({
  oneClient,
  ...props
}: { oneClient: boolean } & Omit<
  ComponentProps<typeof DataTable<StockItem>>,
  "label" | "columns" | "rowId"
>) {
  return (
    // On a phone the SKU sits under the name, so its own column (the second) goes away.
    <div className="max-md:[&_:is(td,th):nth-child(2)]:hidden">
      <DataTable
        label="Stock"
        columns={oneClient ? COLUMNS_ONE_CLIENT : COLUMNS}
        rowId={(i) => i.sku.id}
        {...props}
      />
    </div>
  );
}
