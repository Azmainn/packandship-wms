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
import { clientCreateInputSchema } from "@pns/domain";
import { Can } from "../auth/decorators";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { pageQuerySchema } from "../common/cursor";
import { parseInput } from "../common/errors";
import { ClientsService } from "./clients.service";

/** Clients (spec 0009): admins create, every role reads the clients in its scope. */
@Controller("v1/clients")
export class ClientsController {
  constructor(@Inject(ClientsService) private readonly clients: ClientsService) {}

  @Post()
  @Can("clients.manage")
  @HttpCode(201)
  create(@CurrentAuth() auth: RequestAuth, @Body() body: unknown) {
    return this.clients.create(auth, parseInput(clientCreateInputSchema, body));
  }

  @Get()
  @Can("clients.read")
  list(@CurrentAuth() auth: RequestAuth, @Query() query: unknown) {
    const { cursor, limit } = parseInput(pageQuerySchema, query);
    return this.clients.list(auth, cursor, limit);
  }

  @Get(":id")
  @Can("clients.read")
  get(@CurrentAuth() auth: RequestAuth, @Param("id", ParseUUIDPipe) id: string) {
    return this.clients.get(auth, id);
  }
}
