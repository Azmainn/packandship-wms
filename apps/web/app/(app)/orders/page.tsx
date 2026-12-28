import { Suspense } from "react";
import { AppPage } from "@/components/app/app-page";
import { NewOrderDialog } from "@/components/app/order-form-dialog";
import { OrdersPanel } from "@/components/app/orders-panel";
import { OrdersTabs } from "@/components/app/orders-tabs";
import { meCan } from "@/lib/api";
import { requireNav } from "@/lib/server-api";

/**
 * Orders (specs 0016 and 0020): the four tabs of the queue, with the one main action "New
 * order" for `orders.create`. The tab lives in the URL, and the parts below read it there. Each
 * order opens its drawer (spec 0018).
 */
export default async function OrdersPage() {
  const me = await requireNav("orders");
  const canCreate = meCan(me, "orders.create");
  return (
    <AppPage
      title="Orders"
      tabs={
        <Suspense>
          <OrdersTabs />
        </Suspense>
      }
      action={canCreate ? <NewOrderDialog /> : null}
      flush
    >
      <Suspense>
        <OrdersPanel
          canCreate={canCreate}
          role={me.role}
          permissions={me.permissions}
          masked={me.visibility.customer === "masked"}
          canNote={meCan(me, "orders.notes")}
          canEdit={meCan(me, "orders.edit")}
        />
      </Suspense>
    </AppPage>
  );
}
