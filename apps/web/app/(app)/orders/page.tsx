import Link from "next/link";
import { Suspense } from "react";
import { AppPage } from "@/components/app/app-page";
import { NewOrderDialog } from "@/components/app/order-form-dialog";
import { OrdersPanel } from "@/components/app/orders-panel";
import { OrdersTabs } from "@/components/app/orders-tabs";
import { SyncOrders } from "@/components/app/sync-orders";
import { Button } from "@/components/ui/button";
import { meCan } from "@/lib/api";
import { requireNav } from "@/lib/server-api";

/**
 * Orders (specs 0016 and 0020): the four tabs of the queue, with the one main action "New
 * order" for `orders.create`, and "Sync orders" for `stores.sync` (spec 0026). The tab lives in the URL, and the parts below read it there. Each
 * order opens its drawer (spec 0018).
 */
export default async function OrdersPage() {
  const me = await requireNav("orders");
  const canCreate = meCan(me, "orders.create");
  const canSync = meCan(me, "stores.sync");
  return (
    <AppPage
      title="Orders"
      tabs={
        <Suspense>
          <OrdersTabs />
        </Suspense>
      }
      action={
        canCreate || canSync ? (
          <div className="flex max-w-56 flex-wrap items-center justify-end gap-2 md:max-w-96 lg:max-w-none">
            {canSync ? <SyncOrders /> : null}
            {canCreate ? (
              <>
                {/* Spec 0025: many orders at once, from a file. */}
                <Button asChild>
                  <Link href="/orders/import">Import CSV</Link>
                </Button>
                <NewOrderDialog />
              </>
            ) : null}
          </div>
        ) : null
      }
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
