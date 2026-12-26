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
import {
  CLIENT_STATUSES,
  type ClientCommand,
  clientCreateInputSchema,
  clientEditInputSchema,
} from "@pns/domain";
import { z } from "zod";
import { Can } from "../auth/decorators";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { pageQuerySchema } from "../common/cursor";
import { parseInput } from "../common/errors";
import { ClientsService } from "./clients.service";

const listQuerySchema = pageQuerySchema.extend({
  status: z.enum(CLIENT_STATUSES).optional(),
  // Postgres text cannot hold NUL.
  q: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine((q) => !q.includes("\0"))
    .optional(),
});

/** A command takes no input: anything in the body is refused. */
export const noBodySchema = z.strictObject({});

/**
 * Clients (specs 0009 and 0015): admins create, edit and move them between statuses, every
 * role reads the clients in its scope.
 */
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
    return this.clients.list(auth, parseInput(listQuerySchema, query));
  }

  @Get(":id")
  @Can("clients.read")
  get(@CurrentAuth() auth: RequestAuth, @Param("id", ParseUUIDPipe) id: string) {
    return this.clients.get(auth, id);
  }

  @Patch(":id")
  @Can("clients.manage")
  edit(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.clients.edit(auth, id, parseInput(clientEditInputSchema, body));
  }

  @Post(":id/activate")
  @Can("clients.manage")
  @HttpCode(200)
  activate(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.#command(auth, id, "activate", body);
  }

  @Post(":id/pause")
  @Can("clients.manage")
  @HttpCode(200)
  pause(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.#command(auth, id, "pause", body);
  }

  @Post(":id/resume")
  @Can("clients.manage")
  @HttpCode(200)
  resume(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.#command(auth, id, "resume", body);
  }

  @Post(":id/archive")
  @Can("clients.manage")
  @HttpCode(200)
  archive(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.#command(auth, id, "archive", body);
  }

  @Post(":id/restore")
  @Can("clients.manage")
  @HttpCode(200)
  restore(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.#command(auth, id, "restore", body);
  }

  #command(auth: RequestAuth, id: string, command: ClientCommand, body: unknown) {
    // A request with no body at all is as empty as `{}`.
    parseInput(noBodySchema, body ?? {});
    return this.clients.command(auth, id, command);
  }
}
