import { TabLinks } from "@/components/app/tab-links";
import { meCan, type Me } from "@/lib/api";

/** User management's pill tabs; Invites shows only with `invites.read` (spec 0008). */
export function UserTabs({ me, active }: { me: Me; active: "users" | "invites" }) {
  const items = [{ href: "/users", label: "Users", active: active === "users" }];
  if (meCan(me, "invites.read"))
    items.push({ href: "/users/invites", label: "Invites", active: active === "invites" });
  return <TabLinks label="User management sections" items={items} />;
}
