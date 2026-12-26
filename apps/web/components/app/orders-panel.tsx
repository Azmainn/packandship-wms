"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useClientPick } from "@/components/shell/use-client-pick";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { ME_CONTEXT_KEY, meContextSchema, selectedClientId } from "@/lib/context";
import { formIsOpen } from "@/lib/open-form";
import { type OrderFilter, orderKeys, orderListSchema, ordersUrl } from "@/lib/orders";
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

const EMPTY = {
  title: "No orders are ready to ship",
  description: "An order shows here once its address, products, client and stock are all right.",
};

function OrdersList({ filter, oneClient }: { filter: OrderFilter; oneClient: boolean }) {
  const { list } = usePagedList({
    queryKey: orderKeys.list(filter),
    load: (cursor) => {
      // Never away from the New order form, whether it was open when this started or is now.
      const wasOpen = formIsOpen();
      return api(ordersUrl(cursor, filter), {
        schema: orderListSchema,
        keepsPage: () => wasOpen || formIsOpen(),
      });
    },
  });
  return <OrdersTable {...list} oneClient={oneClient} now={useNow()} empty={EMPTY} />;
}

/**
 * The Ready to ship list (spec 0016 AC-13). The sidebar's client pick narrows it; it is only
 * a filter, the server decides what the caller may see.
 */
export function OrdersPanel() {
  const context = useQuery({
    queryKey: ME_CONTEXT_KEY,
    queryFn: () => api("/api/v1/me/context", { schema: meContextSchema }),
  });
  const [stored] = useClientPick();
  const clients = context.data?.clients ?? [];
  if (context.isPending) {
    // Until the clients are known, the pick is not: asking now would show, for a moment,
    // the orders of every client.
    return <OrdersTable rows={undefined} state="loading" oneClient={false} now={0} empty={EMPTY} />;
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
        filter={{ clientId: selectedClientId(clients, stored) }}
        oneClient={clients.length === 1}
      />
    </>
  );
}
