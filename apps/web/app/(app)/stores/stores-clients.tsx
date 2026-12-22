"use client";

import { ClientDrawer } from "@/components/app/client-drawer";
import { ClientsTable } from "@/components/app/clients-table";
import type { DataTableState } from "@/components/app/data-table";
import { CLIENT_PARAM } from "@/lib/clients";
import { useClientList } from "@/lib/clients-query";
import { useDrawerParam } from "@/lib/drawer-param";
import { NewClientDialog } from "./new-client-dialog";

/** Store management's client list and drawer (spec 0009 AC-8, AC-9). */
export function StoresClients({
  canCreate,
  canInvite,
}: {
  canCreate: boolean;
  canInvite: boolean;
}) {
  const { query, pager } = useClientList();
  const { open } = useDrawerParam(CLIENT_PARAM);
  const state: DataTableState = query.isPending
    ? "loading"
    : query.isError
      ? "error"
      : query.data.items.length === 0
        ? "empty"
        : "ready";
  return (
    <>
      <ClientsTable
        rows={query.data?.items}
        state={state}
        error={query.error}
        onRetry={() => void query.refetch()}
        onOpen={(c) => open(c.id)}
        pager={pager}
        empty={{
          title: "No clients yet",
          description: "A client is a brand you ship for. Each gets its own orders and stock.",
          ...(canCreate ? { action: <NewClientDialog /> } : {}),
        }}
      />
      <ClientDrawer canInvite={canInvite} />
    </>
  );
}
