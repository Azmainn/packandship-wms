import { Suspense } from "react";
import { AppPage } from "@/components/app/app-page";
import { NewProductDialog } from "@/components/app/product-form-dialog";
import { ProductsPanel } from "@/components/app/products-panel";
import { meCan } from "@/lib/api";
import { requireNav } from "@/lib/server-api";

/**
 * Inventory (spec 0014 AC-13): the products of the caller's clients, with the one main
 * action "New product" for `catalog.manage`. Feature 14 adds the Stock view and a tab row.
 */
export default async function InventoryPage() {
  const me = await requireNav("inventory");
  const canManage = meCan(me, "catalog.manage");
  // The dialog opens the new product's drawer, which reads the URL.
  const newProduct = canManage ? (
    <Suspense>
      <NewProductDialog />
    </Suspense>
  ) : null;
  return (
    <AppPage title="Inventory" action={newProduct} flush>
      <Suspense>
        <ProductsPanel canManage={canManage} />
      </Suspense>
    </AppPage>
  );
}
