import { Suspense } from "react";
import { AppPage } from "@/components/app/app-page";
import { NewOrderDialog } from "@/components/app/order-form-dialog";
import { OrdersPanel } from "@/components/app/orders-panel";
import { TabLinks } from "@/components/app/tab-links";
import { meCan } from "@/lib/api";
import { requireNav } from "@/lib/server-api";

/**
 * Orders (spec 0016 AC-13, AC-15): the orders that can ship, with the one main action "New
 * order" for `orders.create`. The "All orders" tab comes with slice 2.
 */
export default async function OrdersPage() {
  const me = await requireNav("orders");
  return (
    <AppPage
      title="Orders"
      tabs={
        <TabLinks
          label="Order lists"
          items={[{ href: "/orders", label: "Ready to ship", active: true }]}
        />
      }
      action={meCan(me, "orders.create") ? <NewOrderDialog /> : null}
      flush
    >
      <Suspense>
        <OrdersPanel />
      </Suspense>
    </AppPage>
  );
}
