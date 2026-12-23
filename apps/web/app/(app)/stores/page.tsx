import { Suspense } from "react";
import { AppPage } from "@/components/app/app-page";
import { ClientsPanel } from "@/components/app/clients-panel";
import { meCan } from "@/lib/api";
import { requireNav } from "@/lib/server-api";
import { NewClientDialog } from "./new-client-dialog";

/**
 * Store management (spec 0009 AC-8): the clients in the caller's scope with the one
 * main action "New client". The nav row needs `clients.manage` (spec 0008), so any
 * other role gets the not found page.
 */
export default async function StoresPage() {
  const me = await requireNav("stores");
  return (
    <AppPage
      title="Store management"
      action={
        // The dialog opens the new client's drawer, which reads the URL.
        <Suspense>
          <NewClientDialog />
        </Suspense>
      }
      flush
    >
      <Suspense>
        <ClientsPanel
          canInvite={meCan(me, "invites.manage")}
          empty={{
            title: "No clients yet",
            description: "A client is a brand you ship for. Each gets its own orders and stock.",
            action: <NewClientDialog />,
          }}
        />
      </Suspense>
    </AppPage>
  );
}
