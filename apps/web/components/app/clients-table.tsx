"use client";

import type { ComponentProps } from "react";
import type { ClientSummary } from "@/lib/clients";
import { DataTable, type DataTableColumn } from "./data-table";
import { ClientStatusPill } from "./status-pill";

const CLIENT_COLUMNS: DataTableColumn<ClientSummary>[] = [
  { id: "name", header: "Name", cell: (c) => <span className="font-medium">{c.name}</span> },
  { id: "code", header: "Code", cell: (c) => <span className="tabular-nums">{c.code}</span> },
  { id: "warehouse", header: "Warehouse", cell: (c) => c.warehouse.name },
  { id: "status", header: "Status", cell: (c) => <ClientStatusPill status={c.status} /> },
];

/**
 * The clients table of Store management and of Overview's "Your clients" (spec 0009,
 * Screens): Name, Code, Warehouse, Status, newest first, paged by the server. A row
 * opens the read only client drawer.
 */
export function ClientsTable(
  props: Omit<ComponentProps<typeof DataTable<ClientSummary>>, "label" | "columns" | "rowId">,
) {
  return <DataTable label="Clients" columns={CLIENT_COLUMNS} rowId={(c) => c.id} {...props} />;
}
