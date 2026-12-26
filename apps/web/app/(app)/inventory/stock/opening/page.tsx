import { Suspense } from "react";
import { OpeningStockForm } from "@/components/app/opening-stock-form";
import { requireNav } from "@/lib/server-api";

/** Opening stock (spec 0017 AC-22). The form draws the page, because its main action needs the counts. */
export default async function OpeningStockPage() {
  await requireNav("inventory", "stock.work");
  return (
    <Suspense>
      <OpeningStockForm />
    </Suspense>
  );
}
