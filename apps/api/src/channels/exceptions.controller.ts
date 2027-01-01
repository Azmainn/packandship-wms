import {
  Body,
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
import { parseNoBody } from "../common/no-body";
import { ExceptionsService } from "./exceptions.service";

/** "Needs attention" (spec 0026 AC-15): admins and supervisors. */
@Controller("v1/exceptions")
export class ExceptionsController {
  constructor(@Inject(ExceptionsService) private readonly exceptions: ExceptionsService) {}

  @Get()
  @Can("exceptions.read")
  list(@CurrentAuth() auth: RequestAuth, @Query() query: unknown) {
    return this.exceptions.list(auth, parseInput(pageQuerySchema, query));
  }

  @Post(":id/resolve")
  @Can("exceptions.read")
  @HttpCode(200)
  resolve(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    parseNoBody(body);
    return this.exceptions.resolve(auth, id);
  }
}
