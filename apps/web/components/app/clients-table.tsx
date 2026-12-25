"use client";

import type { ComponentProps } from "react";
import type { ClientSummary } from "@/lib/clients";
import { DataTable, type DataTableColumn } from "./data-table";
import { ClientStatusPill } from "./status-pill";

const CLIENT_COLUMNS: DataTableColumn<ClientSummary>[] = [
  {
    id: "name",
    header: "Name",
    cell: (c) => (
      // Blocks, not a grid: the cell must stay as wide as its text on a narrow screen.
      <span className="block max-w-80">
        <span className="block truncate font-medium">{c.name}</span>
        {/* On a phone the Code column is empty and the code sits here, so the status fits. */}
        <span className="block truncate text-xs text-muted-foreground md:hidden">{c.code}</span>
      </span>
    ),
  },
  {
    id: "code",
    header: <span className="hidden md:inline">Code</span>,
    cell: (c) => <span className="hidden tabular-nums md:inline">{c.code}</span>,
  },
  { id: "warehouse", header: "Warehouse", cell: (c) => c.warehouse.name },
  { id: "status", header: "Status", cell: (c) => <ClientStatusPill status={c.status} /> },
];

/**
 * The clients table of Store management and of Overview's "Your clients" (spec 0009,
 * Screens): Name, Code, Warehouse, Status, newest first, paged by the server. A row
 * opens the client drawer.
 */
export function ClientsTable(
  props: Omit<ComponentProps<typeof DataTable<ClientSummary>>, "label" | "columns" | "rowId">,
) {
  return <DataTable label="Clients" columns={CLIENT_COLUMNS} rowId={(c) => c.id} {...props} />;
}
