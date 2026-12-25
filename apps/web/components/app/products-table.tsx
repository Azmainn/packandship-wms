"use client";

import type { ComponentProps } from "react";
import type { Sku } from "@/lib/skus";
import { DataTable, type DataTableColumn } from "./data-table";
import { Weight } from "./money";
import { ProductPhoto } from "./product-photo";

const NOT_SET = <span className="text-muted-foreground">Not set</span>;

const PRODUCT: DataTableColumn<Sku> = {
  id: "product",
  header: "Product",
  cell: (p) => (
    <span className="inline-flex items-center gap-3">
      <ProductPhoto src={p.imageUrl} alt="" />
      {/* Blocks, not a grid: the cell must stay as wide as its text on a narrow screen. */}
      <span className="block max-w-80">
        <span className="block truncate font-medium">{p.name}</span>
        {/* On a phone the SKU column is off to the side, so the code comes along here. */}
        <span className="block truncate text-xs text-muted-foreground md:hidden">{p.sku}</span>
      </span>
    </span>
  ),
};
const SKU: DataTableColumn<Sku> = {
  id: "sku",
  header: "SKU",
  cell: (p) => <span className="block max-w-60 truncate">{p.sku}</span>,
};
const CLIENT: DataTableColumn<Sku> = {
  id: "client",
  header: "Client",
  cell: (p) => <span className="block max-w-60 truncate">{p.client.name}</span>,
};
const BARCODE: DataTableColumn<Sku> = {
  id: "barcode",
  header: "Barcode",
  cell: (p) =>
    p.barcodes.length === 0 ? (
      NOT_SET
    ) : (
      <span className="flex items-center gap-2 tabular-nums">
        <span className="max-w-60 truncate">{p.barcodes[0]}</span>
        {p.barcodes.length > 1 ? (
          <span className="text-muted-foreground">+{p.barcodes.length - 1}</span>
        ) : null}
      </span>
    ),
};
const WEIGHT: DataTableColumn<Sku> = {
  id: "weight",
  header: "Weight",
  align: "end",
  cell: (p) => (p.weightOz === null ? NOT_SET : <Weight ounces={p.weightOz} />),
};

const COLUMNS = [PRODUCT, SKU, CLIENT, BARCODE, WEIGHT];
const COLUMNS_ONE_CLIENT = [PRODUCT, SKU, BARCODE, WEIGHT];

/**
 * The products table (spec 0014 AC-13), newest first, paged by the server. A row opens the
 * product drawer. With one client on screen the Client column would say the same on every
 * row, so it is left out.
 */
export function ProductsTable({
  oneClient,
  ...props
}: { oneClient: boolean } & Omit<
  ComponentProps<typeof DataTable<Sku>>,
  "label" | "columns" | "rowId"
>) {
  return (
    <DataTable
      label="Products"
      columns={oneClient ? COLUMNS_ONE_CLIENT : COLUMNS}
      rowId={(p) => p.id}
      {...props}
    />
  );
}
