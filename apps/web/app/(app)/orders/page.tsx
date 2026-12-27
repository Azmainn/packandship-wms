import { Suspense } from "react";
import { AppPage } from "@/components/app/app-page";
import { NewOrderDialog } from "@/components/app/order-form-dialog";
import { OrdersPanel } from "@/components/app/orders-panel";
import { TabLinks } from "@/components/app/tab-links";
import { meCan } from "@/lib/api";
import { tabHref, tabOf } from "@/lib/orders";
import { requireNav } from "@/lib/server-api";

/**
 * Orders (spec 0016 AC-13, AC-15): what can ship, and under All orders every order with its
 * status and why it waits, with the one main action "New order" for `orders.create`. Each opens
 * its drawer (spec 0018).
 */
export default async function OrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  const me = await requireNav("orders");
  const tab = tabOf((await searchParams).tab);
  const canCreate = meCan(me, "orders.create");
  return (
    <AppPage
      title="Orders"
      tabs={
        <TabLinks
          label="Order lists"
          items={[
            { href: tabHref("ready"), label: "Ready to ship", active: tab === "ready" },
            { href: tabHref("all"), label: "All orders", active: tab === "all" },
          ]}
        />
      }
      action={canCreate ? <NewOrderDialog /> : null}
      flush
    >
      <Suspense>
        <OrdersPanel
          tab={tab}
          canCreate={canCreate}
          role={me.role}
          masked={me.visibility.customer === "masked"}
          canNote={meCan(me, "orders.notes")}
        />
      </Suspense>
    </AppPage>
  );
}
