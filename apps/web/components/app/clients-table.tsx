"use client";

import type { ReactNode } from "react";
import type { PagerProps } from "@/components/app/pager";
import { DataTable, type DataTableColumn, type DataTableState } from "./data-table";
import { ClientStatusPill } from "./status-pill";
import type { ClientSummary } from "@/lib/clients";

export const CLIENT_COLUMNS: DataTableColumn<ClientSummary>[] = [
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
export function ClientsTable({
  rows,
  state,
  error,
  onRetry,
  onOpen,
  pager,
  empty,
}: {
  rows: readonly ClientSummary[] | undefined;
  state: DataTableState;
  error?: unknown;
  onRetry: () => void;
  onOpen: (client: ClientSummary) => void;
  pager: PagerProps;
  empty: { title: ReactNode; description?: ReactNode; action?: ReactNode };
}) {
  return (
    <DataTable
      label="Clients"
      columns={CLIENT_COLUMNS}
      rows={rows}
      rowId={(c) => c.id}
      state={state}
      error={error}
      onRetry={onRetry}
      onRowClick={onOpen}
      empty={empty}
      pager={pager}
    />
  );
}
