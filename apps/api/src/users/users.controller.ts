import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { userChangeInputSchema } from "@pns/shared";
import { Can } from "../auth/decorators";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { pageQuerySchema } from "../common/cursor";
import { parseInput } from "../common/errors";
import { parseNoBody } from "../common/no-body";
import { InviteService } from "../invites/invite.service";
import { UsersService } from "./users.service";

/**
 * The user list (spec 0005), the two factor reset (spec 0004 AC-13), and deactivate,
 * reactivate and change (spec 0024).
 */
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

  @Post(":id/deactivate")
  @Can("users.manage")
  @HttpCode(200)
  deactivate(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    parseNoBody(body);
    return this.users.deactivate(auth, id);
  }

  @Post(":id/reactivate")
  @Can("users.manage")
  @HttpCode(200)
  reactivate(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    parseNoBody(body);
    return this.users.reactivate(auth, id);
  }

  @Patch(":id")
  @Can("users.manage")
  change(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    // A client admin holds users.manage and may not change anyone: 403, whatever they sent.
    this.users.assertMayChange(auth);
    return this.users.change(auth, id, parseInput(userChangeInputSchema, body));
  }

  @Post(":id/two-factor/reset")
  @Can("users.reset_two_factor")
  @HttpCode(200)
  async resetTwoFactor(@CurrentAuth() auth: RequestAuth, @Param("id", ParseUUIDPipe) id: string) {
    await this.invites.resetTwoFactor({ userId: auth.userId, scope: auth.scope }, id);
    return { reset: true };
  }
}
