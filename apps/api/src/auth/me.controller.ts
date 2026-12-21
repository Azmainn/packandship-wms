import { Controller, Get, Inject } from "@nestjs/common";
import { schema as s, type Database } from "@pns/db";
import { eq } from "drizzle-orm";
import { DATABASE } from "../infra.module";
import { permissionsFor, visibilityFor } from "@pns/domain";
import { AllowWithoutMfa, Can } from "./decorators";
import { CurrentAuth, type RequestAuth } from "./request-auth";

/** `GET /api/v1/me`: who is signed in. Allowed before two factor setup (AC-5). */
@Controller("v1/me")
export class MeController {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  @Get()
  @Can("me.read")
  @AllowWithoutMfa()
  async me(@CurrentAuth() auth: RequestAuth) {
    const user = await this.db.withScope(auth.scope, async (tx) => {
      const [row] = await tx
        .select({ email: s.users.email, name: s.users.name })
        .from(s.users)
        .where(eq(s.users.id, auth.userId));
      return row;
    });
    return {
      id: auth.userId,
      email: user?.email ?? null,
      name: user?.name ?? null,
      role: auth.role,
      orgId: auth.orgId,
      clientIds: auth.scope.clientIds,
      mfa: auth.mfa,
      // What the web may show (spec 0005 AC-8); the server still checks every call.
      permissions: permissionsFor(auth.role),
      visibility: visibilityFor(auth.role),
    };
  }
}
