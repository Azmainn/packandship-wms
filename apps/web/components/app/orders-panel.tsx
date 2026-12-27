"use client";

import type { Role } from "@pns/domain";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useDrawerParam } from "@/lib/drawer-param";
import {
  ORDER_PARAM,
  type OrderFilter,
  orderKeys,
  orderListSchema,
  type OrderTab,
  ordersUrl,
} from "@/lib/orders";
import { queueEmpty, queueHref, queueStateOf } from "@/lib/order-queue";
import { usePagedList } from "@/lib/paged-list";
import { OrderDrawer } from "./order-drawer";
import { OrdersTable } from "./orders-table";
import { useClientFilter } from "./use-client-filter";

/** The browser's clock, moved on once a minute, so an open page does not show old ages. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function emptyOf(tab: OrderTab, canCreate: boolean, client: string | null) {
  const { title, description, action } = queueEmpty(tab, { client, canCreate });
  return {
    title,
    description,
    action:
      action === "openAll" ? (
        <Button asChild>
          <Link href={queueHref({ tab: "all" })}>Open All orders</Link>
        </Button>
      ) : undefined,
  };
}

function OrdersList({
  filter,
  oneClient,
  empty,
  drawer,
  masked,
}: {
  masked: boolean;
  filter: OrderFilter;
  oneClient: boolean;
  drawer: ReturnType<typeof useDrawerParam>;
  empty: ReturnType<typeof emptyOf>;
}) {
  const { list } = usePagedList({
    queryKey: orderKeys.list(filter),
    load: (cursor) => api(ordersUrl(cursor, filter), { schema: orderListSchema }),
  });
  return (
    <OrdersTable
      {...list}
      tab={filter.tab}
      oneClient={oneClient}
      masked={masked}
      now={useNow()}
      empty={empty}
      drawer={drawer}
    />
  );
}

/** One tab's list, and over it the drawer of the order the URL names (spec 0018 AC-19). */
export function OrdersPanel({
  canCreate,
  role,
  masked,
  canNote,
  canEdit,
}: {
  canCreate: boolean;
  role: Role;
  /** This person sees customer details in part only. */
  masked: boolean;
  canNote: boolean;
  canEdit: boolean;
}) {
  const drawer = useDrawerParam(ORDER_PARAM);
  const { tab } = queueStateOf(useSearchParams());
  return (
    <>
      <PickedList tab={tab} canCreate={canCreate} drawer={drawer} masked={masked} />
      <OrderDrawer
        drawer={drawer}
        role={role}
        masked={masked}
        canNote={canNote}
        canEdit={canEdit}
      />
    </>
  );
}

/**
 * The list of a tab (spec 0016 AC-13). The sidebar's client pick narrows it; it is only a
 * filter, the server decides what the caller may see.
 */
function PickedList({
  tab,
  canCreate,
  drawer,
  masked,
}: {
  tab: OrderTab;
  canCreate: boolean;
  drawer: ReturnType<typeof useDrawerParam>;
  masked: boolean;
}) {
  const { context, clients, stored, clientId } = useClientFilter();
  if (context.isPending) {
    // Until the clients are known, the pick is not: asking now would show, for a moment,
    // the orders of every client.
    return (
      <OrdersTable
        tab={tab}
        rows={undefined}
        state="loading"
        oneClient={false}
        masked={masked}
        now={0}
        empty={emptyOf(tab, canCreate, null)}
      />
    );
  }
  // The caller's one client is no narrowing: there is nothing else to choose.
  const narrowedTo =
    clients.length > 1 ? (clients.find((c) => c.id === clientId)?.name ?? null) : null;
  return (
    <>
      {context.isError && !context.data && stored !== null ? (
        // Without the client list the pick cannot be checked, so it is not used: say so.
        <div role="status" className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
          Your clients could not be loaded, so this list is not narrowed to the one you picked.
          <Button size="sm" onClick={() => void context.refetch()}>
            Retry
          </Button>
        </div>
      ) : null}
      <OrdersList
        filter={{ tab, clientId }}
        oneClient={clients.length === 1}
        masked={masked}
        empty={emptyOf(tab, canCreate, narrowedTo)}
        drawer={drawer}
      />
    </>
  );
}
