import { AppPage } from "@/components/app/app-page";
import { meCan } from "@/lib/api";
import { requireNav } from "@/lib/server-api";
import { UserTabs } from "../tabs";
import { InvitesManager } from "./invites-manager";

export default async function InvitesPage() {
  const me = await requireNav("users", "invites.read");
  return (
    <AppPage title="User management" tabs={<UserTabs me={me} active="invites" />}>
      {/* Staff roles only for an all clients caller who may invite (the API checks again). */}
      <InvitesManager
        canManage={meCan(me, "invites.manage")}
        canInviteStaff={meCan(me, "invites.manage") && me.clientIds === "all"}
      />
    </AppPage>
  );
}
