import {
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from "@nestjs/common";
import { schema as s, type Database } from "@pns/db";
import { desc, eq } from "drizzle-orm";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { afterCursor, encodeCursor, exactTime, pageQuerySchema } from "../common/cursor";
import { ApiError, parseInput } from "../common/errors";
import { DATABASE } from "../infra.module";
import { InviteService } from "../invites/invite.service";

const adminOnly = (auth: RequestAuth) => {
  // Feature 7 moves this into the central policy.
  if (auth.role !== "admin") throw new ApiError(403, "FORBIDDEN", "Not allowed");
};

/** Users of the org (admin only, spec 0004) and the two factor reset (AC-13). */
@Controller("v1/users")
export class UsersController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(InviteService) private readonly invites: InviteService,
  ) {}

  @Get()
  async list(@CurrentAuth() auth: RequestAuth, @Query() query: unknown) {
    adminOnly(auth);
    const { cursor, limit } = parseInput(pageQuerySchema, query);
    return this.db.withScope(auth.scope, async (tx) => {
      const rows = await tx
        .select({
          id: s.users.id,
          name: s.users.name,
          email: s.users.email,
          role: s.users.role,
          status: s.users.status,
          mfaEnabled: s.authUser.twoFactorEnabled,
          at: exactTime(s.users.createdAt),
        })
        .from(s.users)
        .leftJoin(s.authUser, eq(s.authUser.id, s.users.id))
        .where(afterCursor(s.users.createdAt, s.users.id, cursor))
        .orderBy(desc(s.users.createdAt), desc(s.users.id))
        .limit(limit + 1);
      const page = rows.slice(0, limit);
      return {
        items: page.map(({ at: _, mfaEnabled, ...r }) => ({
          ...r,
          mfaEnabled: mfaEnabled ?? false,
        })),
        nextCursor: rows.length > limit ? encodeCursor(page.at(-1)!.at, page.at(-1)!.id) : null,
      };
    });
  }

  @Post(":id/two-factor/reset")
  @HttpCode(200)
  async resetTwoFactor(@CurrentAuth() auth: RequestAuth, @Param("id", ParseUUIDPipe) id: string) {
    adminOnly(auth);
    await this.invites.resetTwoFactor({ userId: auth.userId, scope: auth.scope }, id);
    return { reset: true };
  }
}
