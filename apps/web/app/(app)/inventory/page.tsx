import { Suspense } from "react";
import { AppPage } from "@/components/app/app-page";
import { NewProductDialog } from "@/components/app/product-form-dialog";
import { ProductsPanel } from "@/components/app/products-panel";
import { meCan } from "@/lib/api";
import { requireNav } from "@/lib/server-api";
import { InventoryTabs } from "./tabs";

/**
 * Inventory (spec 0014 AC-13): the products of the caller's clients, with the one main
 * action "New product" for `catalog.manage`. The Stock tab beside it is spec 0017's.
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
    <AppPage title="Inventory" tabs={<InventoryTabs active="products" />} action={newProduct} flush>
      <Suspense>
        <ProductsPanel canManage={canManage} />
      </Suspense>
    </AppPage>
  );
}
