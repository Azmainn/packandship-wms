"use client";

import type { ComponentProps } from "react";
import { api } from "@/lib/api";
import { CLIENT_PARAM, clientKeys, clientListSchema } from "@/lib/clients";
import { useDrawerParam } from "@/lib/drawer-param";
import { pageUrl, usePagedList } from "@/lib/paged-list";
import { ClientDrawer } from "./client-drawer";
import { ClientsTable } from "./clients-table";

/**
 * The clients in the caller's scope, newest first, and the read only drawer a row
 * opens (spec 0009 AC-5, AC-9): Store management and Overview's "Your clients".
 */
export function ClientsPanel({
  canInvite,
  empty,
}: {
  canInvite: boolean;
  empty: ComponentProps<typeof ClientsTable>["empty"];
}) {
  const { list } = usePagedList({
    queryKey: clientKeys.lists,
    load: (cursor) => api(pageUrl("/api/v1/clients", cursor), { schema: clientListSchema }),
  });
  const drawer = useDrawerParam(CLIENT_PARAM);
  return (
    <>
      <ClientsTable {...list} drawer={drawer} empty={empty} />
      <ClientDrawer canInvite={canInvite} />
    </>
  );
}
