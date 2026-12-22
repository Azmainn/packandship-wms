import { redirect } from "next/navigation";

/** Moved to User management (spec 0008 AC-17). */
export default function Page() {
  redirect("/users/invites");
}
