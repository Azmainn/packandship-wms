import {
  Body,
  Controller,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from "@nestjs/common";
import { type StoreCommand, storeCreateInputSchema, storeRenameInputSchema } from "@pns/domain";
import { Can } from "../auth/decorators";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { parseInput } from "../common/errors";
import { noBodySchema } from "./clients.controller";
import { StoresService } from "./stores.service";

/** A client's stores (spec 0015): admins add, rename, pause, archive and restore them. */
@Controller("v1/clients/:id/stores")
export class StoresController {
  constructor(@Inject(StoresService) private readonly stores: StoresService) {}

  @Post()
  @Can("clients.manage")
  @HttpCode(201)
  create(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.stores.create(auth, id, parseInput(storeCreateInputSchema, body));
  }

  @Patch(":storeId")
  @Can("clients.manage")
  rename(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("storeId", ParseUUIDPipe) storeId: string,
    @Body() body: unknown,
  ) {
    return this.stores.rename(auth, id, storeId, parseInput(storeRenameInputSchema, body));
  }

  @Post(":storeId/pause")
  @Can("clients.manage")
  @HttpCode(200)
  pause(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("storeId", ParseUUIDPipe) storeId: string,
    @Body() body: unknown,
  ) {
    return this.#command(auth, id, storeId, "pause", body);
  }

  @Post(":storeId/resume")
  @Can("clients.manage")
  @HttpCode(200)
  resume(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("storeId", ParseUUIDPipe) storeId: string,
    @Body() body: unknown,
  ) {
    return this.#command(auth, id, storeId, "resume", body);
  }

  @Post(":storeId/archive")
  @Can("clients.manage")
  @HttpCode(200)
  archive(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("storeId", ParseUUIDPipe) storeId: string,
    @Body() body: unknown,
  ) {
    return this.#command(auth, id, storeId, "archive", body);
  }

  @Post(":storeId/restore")
  @Can("clients.manage")
  @HttpCode(200)
  restore(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("storeId", ParseUUIDPipe) storeId: string,
    @Body() body: unknown,
  ) {
    return this.#command(auth, id, storeId, "restore", body);
  }

  #command(auth: RequestAuth, id: string, storeId: string, command: StoreCommand, body: unknown) {
    // A request with no body at all is as empty as `{}`.
    parseInput(noBodySchema, body ?? {});
    return this.stores.command(auth, id, storeId, command);
  }
}
