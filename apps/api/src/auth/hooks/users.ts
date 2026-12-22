import { schema as s, withBootstrapScope, type Database } from "@pns/db";
import { eq } from "drizzle-orm";

/** Our users row for an auth user, read in the user's org (spec 0003 bootstrap scope). */
export async function loadUser(db: Database, userId: string, orgId: string) {
  return withBootstrapScope(db, orgId, async (tx) => {
    const [row] = await tx
      .select({
        id: s.users.id,
        orgId: s.users.orgId,
        role: s.users.role,
        status: s.users.status,
        name: s.users.name,
        email: s.users.email,
      })
      .from(s.users)
      .where(eq(s.users.id, userId));
    return row;
  });
}
