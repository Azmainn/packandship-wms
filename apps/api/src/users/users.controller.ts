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
import { Can } from "../auth/decorators";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { pageQuerySchema } from "../common/cursor";
import { parseInput } from "../common/errors";
import { InviteService } from "../invites/invite.service";
import { UsersService } from "./users.service";

/** The user list (spec 0005) and the two factor reset (spec 0004 AC-13). */
@Controller("v1/users")
export class UsersController {
  constructor(
    @Inject(UsersService) private readonly users: UsersService,
    @Inject(InviteService) private readonly invites: InviteService,
  ) {}

  @Get()
  @Can("users.read")
  list(@CurrentAuth() auth: RequestAuth, @Query() query: unknown) {
    const { cursor, limit } = parseInput(pageQuerySchema, query);
    return this.users.list(auth, cursor, limit);
  }

  @Post(":id/two-factor/reset")
  @Can("users.reset_two_factor")
  @HttpCode(200)
  async resetTwoFactor(@CurrentAuth() auth: RequestAuth, @Param("id", ParseUUIDPipe) id: string) {
    await this.invites.resetTwoFactor({ userId: auth.userId, scope: auth.scope }, id);
    return { reset: true };
  }
}
