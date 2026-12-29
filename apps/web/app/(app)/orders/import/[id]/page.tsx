import { AppPage } from "@/components/app/app-page";
import { ImportPanel } from "@/components/app/import-panel";
import { requireNav } from "@/lib/server-api";

/**
 * One uploaded file (spec 0025): its preview, its columns, the start and how it went. An id
 * that is wrong, unknown or another client's all read as "not available".
 */
export default async function ImportPage({ params }: { params: Promise<{ id: string }> }) {
  await requireNav("orders", "orders.create");
  const { id } = await params;
  return (
    <AppPage title="Import orders" flush>
      <ImportPanel id={id} />
    </AppPage>
  );
}
