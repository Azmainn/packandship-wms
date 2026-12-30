import { AppPage } from "@/components/app/app-page";
import { ImportUpload } from "@/components/app/import-upload";
import { requireNav } from "@/lib/server-api";

/** A file of orders for one client (spec 0025 AC-1), for `orders.create`. */
export default async function ImportOrdersPage() {
  await requireNav("orders", "orders.create");
  return (
    <AppPage title="Import orders">
      <ImportUpload />
    </AppPage>
  );
}
