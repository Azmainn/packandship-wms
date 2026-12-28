"use client";

import type { ComponentProps } from "react";
import { api } from "@/lib/api";
import {
  CLIENT_PARAM,
  type ClientFilter,
  clientKeys,
  clientListSchema,
  clientsUrl,
  NO_FILTER,
} from "@/lib/clients";
import { useDrawerParam } from "@/lib/drawer-param";
import { usePagedList } from "@/lib/paged-list";
import { ClientDrawer } from "./client-drawer";
import { ClientsFilterBar, useClientFilter } from "./clients-filter";
import { ClientsTable } from "./clients-table";

type Empty = ComponentProps<typeof ClientsTable>["empty"];

function ClientsList({ filter, empty }: { filter: ClientFilter; empty: Empty }) {
  const { list } = usePagedList({
    queryKey: clientKeys.list(filter),
    load: (cursor) => api(clientsUrl(cursor, filter), { schema: clientListSchema }),
  });
  const drawer = useDrawerParam(CLIENT_PARAM);
  return <ClientsTable {...list} drawer={drawer} empty={empty} />;
}

/**
 * The clients in the caller's scope, newest first, and the read only drawer a row opens
 * (spec 0009 AC-10): Overview's "Your clients".
 */
export function ClientsPanel({
  canInvite,
  canMatch,
  empty,
}: {
  canInvite: boolean;
  canMatch: boolean;
  empty: Empty;
}) {
  return (
    <>
      <ClientsList filter={NO_FILTER} empty={empty} />
      <ClientDrawer canInvite={canInvite} canManage={false} canMatch={canMatch} />
    </>
  );
}

/** Store management's list, with its search and status filter (spec 0015 AC-15). */
export function ManagedClientsPanel({
  canInvite,
  canManage,
  canMatch,
  empty,
}: {
  canInvite: boolean;
  canManage: boolean;
  canMatch: boolean;
  empty: Empty;
}) {
  const state = useClientFilter();
  const filtered = state.filter.q !== "" || state.filter.status !== null;
  return (
    <>
      <ClientsFilterBar state={state} />
      <ClientsList
        filter={state.filter}
        empty={
          filtered
            ? {
                title: "No client matches",
                description: "Search by name, or by the start of a code. Try another status.",
              }
            : empty
        }
      />
      <ClientDrawer canInvite={canInvite} canManage={canManage} canMatch={canMatch} />
    </>
  );
}
