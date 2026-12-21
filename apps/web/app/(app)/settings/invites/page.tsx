import { notFound } from "next/navigation";
import { meCan } from "../../../../lib/api";
import { requireReadyMe } from "../../../../lib/server-api";
import { Sheet } from "../../../ui";
import { InvitesManager } from "./invites-manager";

export default async function InvitesPage() {
  const me = await requireReadyMe();
  if (!meCan(me, "invites.read")) notFound();
  return (
    <Sheet label="Settings" title="Invites" wide>
      <InvitesManager isAdmin={me.role === "admin"} />
    </Sheet>
  );
}
