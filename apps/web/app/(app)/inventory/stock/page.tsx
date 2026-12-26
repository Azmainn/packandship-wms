import Link from "next/link";
import { Suspense } from "react";
import { AppPage } from "@/components/app/app-page";
import { StockPanel } from "@/components/app/stock-panel";
import { Button } from "@/components/ui/button";
import { meCan } from "@/lib/api";
import { requireNav } from "@/lib/server-api";
import { InventoryTabs } from "../tabs";

/** The Stock tab (spec 0017 AC-21): on hand per product; warehouse staff enter the first count. */
export default async function StockPage() {
  const me = await requireNav("inventory");
  const enter = meCan(me, "stock.work") ? (
    <Button asChild variant="primary">
      <Link href="/inventory/stock/opening">Enter opening stock</Link>
    </Button>
  ) : null;
  return (
    <AppPage title="Inventory" tabs={<InventoryTabs active="stock" />} action={enter} flush>
      <Suspense>
        <StockPanel />
      </Suspense>
    </AppPage>
  );
}
