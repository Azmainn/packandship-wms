import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Put,
  Query,
  Redirect,
} from "@nestjs/common";
import { storeKeysInputSchema } from "@pns/shared";
import { z } from "zod";
import { Can } from "../auth/decorators";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { parseInput } from "../common/errors";
import { parseNoBody } from "../common/no-body";
import { ConnectionService } from "./connection.service";

/** Every value as one text: a name that comes twice, or a list, is no return of Shopify's. */
const returnSchema = z.record(z.string(), z.string().max(4_000));

/** A store's connection to its sales channel (spec 0022): admins only. */
@Controller("v1")
export class ConnectionController {
  constructor(@Inject(ConnectionService) private readonly connection: ConnectionService) {}

  @Put("clients/:id/stores/:storeId/connection")
  @Can("clients.manage")
  save(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("storeId", ParseUUIDPipe) storeId: string,
    @Body() body: unknown,
  ) {
    return this.connection.saveKeys(auth, id, storeId, parseInput(storeKeysInputSchema, body));
  }

  @Get("clients/:id/stores/:storeId/connection")
  @Can("clients.manage")
  read(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("storeId", ParseUUIDPipe) storeId: string,
  ) {
    return this.connection.read(auth, id, storeId);
  }

  @Delete("clients/:id/stores/:storeId/connection")
  @Can("clients.manage")
  disconnect(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("storeId", ParseUUIDPipe) storeId: string,
    @Body() body: unknown,
  ) {
    parseNoBody(body);
    return this.connection.disconnect(auth, id, storeId);
  }

  /** The admin's own browser comes back here from Shopify, so their session decides. */
  @Get("channels/shopify/callback")
  @Can("clients.manage")
  @Redirect()
  async callback(@CurrentAuth() auth: RequestAuth, @Query() query: unknown) {
    const parsed = returnSchema.safeParse(query);
    const url = parsed.success
      ? await this.connection.finish(auth, parsed.data)
      : this.connection.refusedPage("QUERY_INVALID");
    return { url, statusCode: 302 };
  }
}
