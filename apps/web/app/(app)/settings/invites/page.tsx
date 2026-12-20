import { notFound } from "next/navigation";
import { requireReadyMe } from "../../../../lib/server-api";
import { Sheet } from "../../../ui";
import { InvitesManager } from "./invites-manager";

export default async function InvitesPage() {
  const me = await requireReadyMe();
  if (me.role !== "admin" && me.role !== "client_admin") notFound();
  return (
    <Sheet label="Settings" title="Invites" wide>
      <InvitesManager isAdmin={me.role === "admin"} />
    </Sheet>
  );
}
