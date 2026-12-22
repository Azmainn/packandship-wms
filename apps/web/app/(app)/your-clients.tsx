"use client";

import { ClientDrawer } from "@/components/app/client-drawer";
import { ClientsTable } from "@/components/app/clients-table";
import type { DataTableState } from "@/components/app/data-table";
import { Sheet } from "@/components/app/sheet";
import { CLIENT_PARAM } from "@/lib/clients";
import { useClientList } from "@/lib/clients-query";
import { useDrawerParam } from "@/lib/drawer-param";

/**
 * Overview's "Your clients" (spec 0009 AC-10): every client the server puts in the
 * caller's scope, with the same table and read only drawer as Store management. It
 * ignores the client switcher, which is only a browser filter.
 */
export function YourClients({ canInvite }: { canInvite: boolean }) {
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
    <Sheet aria-labelledby="your-clients-h" data-testid="your-clients">
      <h2 id="your-clients-h" className="mb-4 text-base font-semibold">
        Your clients
      </h2>
      <ClientsTable
        rows={query.data?.items}
        state={state}
        error={query.error}
        onRetry={() => void query.refetch()}
        onOpen={(c) => open(c.id)}
        pager={pager}
        empty={{ title: "No clients yet" }}
      />
      <ClientDrawer canInvite={canInvite} />
    </Sheet>
  );
}
