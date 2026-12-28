import { Suspense } from "react";
import { AppPage } from "@/components/app/app-page";
import { ManagedClientsPanel } from "@/components/app/clients-panel";
import { ConnectNotice } from "@/components/app/store-connect";
import { meCan } from "@/lib/api";
import { requireNav } from "@/lib/server-api";
import { NewClientDialog } from "./new-client-dialog";

/**
 * Store management (specs 0009 and 0015): the clients in the caller's scope with a search
 * and a status filter, and the one main action "New client". The nav row needs `clients.manage` (spec 0008), so any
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
        <ConnectNotice />
        <ManagedClientsPanel
          canInvite={meCan(me, "invites.manage")}
          canManage={meCan(me, "clients.manage")}
          canMatch={meCan(me, "catalog.manage")}
          empty={{
            title: "No clients yet",
            description:
              "A client is a brand you ship for. Add the first one with New client, at the top of the page.",
          }}
        />
      </Suspense>
    </AppPage>
  );
}
