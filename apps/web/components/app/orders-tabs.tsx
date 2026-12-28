"use client";

import { orderCountsSchema } from "@pns/shared/order-queue";
import { ORDER_TABS } from "@pns/shared/orders";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { api } from "@/lib/api";
import { ORDER_TAB_LABELS, queueHref, queueStateOf } from "@/lib/order-queue";
import { orderKeys } from "@/lib/orders";
import { TabLinks } from "./tab-links";
import { useClientFilter } from "./use-client-filter";

/**
 * The four tabs of the queue (spec 0020 AC-3), and how many orders the two work tabs hold for
 * the sidebar's client (AC-5). No number shows while it loads or after it failed: an old one
 * would be taken for the truth.
 */
export function OrdersTabs() {
  const state = queueStateOf(useSearchParams());
  const { context, clientId } = useClientFilter();
  const counts = useQuery({
    queryKey: orderKeys.counts(clientId),
    queryFn: () =>
      api(`/api/v1/orders/counts${clientId ? `?clientId=${clientId}` : ""}`, {
        schema: orderCountsSchema,
      }),
    // Until the clients are known the pick is not, and the number would be every client's.
    enabled: !context.isPending,
  });
  const numbers = counts.isError ? undefined : counts.data;
  return (
    <TabLinks
      label="Order lists"
      items={ORDER_TABS.map((tab) => {
        const count = tab === "ready" || tab === "hold" ? numbers?.[tab] : undefined;
        return {
          href: queueHref({ ...state, tab }),
          label: ORDER_TAB_LABELS[tab],
          active: tab === state.tab,
          after:
            count === undefined ? undefined : (
              <span className="tabular-nums">{count.toLocaleString("en-US")}</span>
            ),
        };
      })}
    />
  );
}
