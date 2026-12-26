"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useClientPick } from "@/components/shell/use-client-pick";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { ME_CONTEXT_KEY, meContextSchema, selectedClientId } from "@/lib/context";
import {
  type OrderFilter,
  orderKeys,
  orderListSchema,
  type OrderTab,
  ordersUrl,
  tabHref,
} from "@/lib/orders";
import { usePagedList } from "@/lib/paged-list";
import { OrdersTable } from "./orders-table";

/** The browser's clock, moved on once a minute, so an open page does not show old ages. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

const emptyOf = (tab: OrderTab, canCreate: boolean) =>
  tab === "ready"
    ? {
        title: "No orders are ready to ship",
        description: "Orders that can't ship yet wait under All orders, each with its reason.",
        action: (
          <Button asChild>
            <Link href={tabHref("all")}>Open All orders</Link>
          </Button>
        ),
      }
    : {
        title: "No orders yet",
        description: canCreate
          ? "Add the first one with New order, at the top of the page."
          : "Every order shows here, also one that can't ship yet.",
      };

function OrdersList({
  filter,
  oneClient,
  canCreate,
}: {
  filter: OrderFilter;
  oneClient: boolean;
  canCreate: boolean;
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
      now={useNow()}
      empty={emptyOf(filter.tab, canCreate)}
    />
  );
}

/**
 * One tab's list (spec 0016 AC-13). The sidebar's client pick narrows it; it is only a filter,
 * the server decides what the caller may see.
 */
export function OrdersPanel({ tab, canCreate }: { tab: OrderTab; canCreate: boolean }) {
  const context = useQuery({
    queryKey: ME_CONTEXT_KEY,
    queryFn: () => api("/api/v1/me/context", { schema: meContextSchema }),
  });
  const [stored] = useClientPick();
  const clients = context.data?.clients ?? [];
  if (context.isPending) {
    // Until the clients are known, the pick is not: asking now would show, for a moment,
    // the orders of every client.
    return (
      <OrdersTable
        tab={tab}
        rows={undefined}
        state="loading"
        oneClient={false}
        now={0}
        empty={emptyOf(tab, canCreate)}
      />
    );
  }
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
        filter={{ tab, clientId: selectedClientId(clients, stored) }}
        oneClient={clients.length === 1}
        canCreate={canCreate}
      />
    </>
  );
}
