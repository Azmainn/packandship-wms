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
        // On a phone the SKU and the numbers have no column, and sit here on a line each, so a
        // number never gives way to a long code.
        <span className="block text-xs text-muted-foreground md:hidden">
          {/* Clipped, so the link underlines the name only. Large numbers go on to a second line. */}
          <span className="block overflow-hidden whitespace-normal tabular-nums">
            {i.counted
              ? `${formatCount(i.onHand)} on hand · ${formatCount(i.available)} available`
              : "Not counted"}
          </span>
          <span className="block truncate">{i.sku.sku}</span>
        </span>
      }
    />
  ),
};
const SKU: DataTableColumn<StockItem> = {
  id: "sku",
  header: "SKU",
  wideOnly: true,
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
  wideOnly: true,
  align: "end",
  cell: (i) =>
    i.counted ? formatCount(i.onHand) : <span className="text-muted-foreground">Not counted</span>,
};

/** Of a product nobody counted both are 0, in grey: there is nothing to reserve. */
const numberColumn = (
  id: "reserved" | "available",
  header: string,
): DataTableColumn<StockItem> => ({
  id,
  header,
  wideOnly: true,
  align: "end",
  cell: (i) => (
    <span className={i.counted ? undefined : "text-muted-foreground"}>{formatCount(i[id])}</span>
  ),
});
const NUMBERS = [
  ON_HAND,
  numberColumn("reserved", "Reserved"),
  numberColumn("available", "Available"),
];

const COLUMNS = [PRODUCT, SKU, CLIENT, ...NUMBERS];
const COLUMNS_ONE_CLIENT = [PRODUCT, SKU, ...NUMBERS];

/**
 * On hand, reserved and available per product (spec 0017 AC-21, spec 0021 AC-23), newest product first, paged by the server. With one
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
    <DataTable
      label="Stock"
      columns={oneClient ? COLUMNS_ONE_CLIENT : COLUMNS}
      rowId={(i) => i.sku.id}
      {...props}
    />
  );
}
