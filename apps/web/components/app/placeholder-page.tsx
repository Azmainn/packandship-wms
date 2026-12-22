import { navItem, placeholderText, type NavKey } from "@/lib/nav";
import { requireNav } from "@/lib/server-api";
import { AppPage } from "./app-page";
import { EmptyState } from "./states";

/** A nav item whose screen is not built yet (spec 0008 AC-17). Guarded like the real page. */
export async function PlaceholderPage({ navKey }: { navKey: NavKey }) {
  await requireNav(navKey);
  const item = navItem(navKey);
  return (
    <AppPage title={item.label}>
      <EmptyState
        title="Not built yet"
        description={placeholderText(item.phase ?? "a later phase")}
      />
    </AppPage>
  );
}
