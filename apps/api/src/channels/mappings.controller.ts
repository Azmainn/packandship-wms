import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from "@nestjs/common";
import { storeMappingInputSchema, storeMappingsQuerySchema } from "@pns/shared";
import { Can } from "../auth/decorators";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { parseInput } from "../common/errors";
import { parseNoBody } from "../common/no-body";
import { MappingsService } from "./mappings.service";

/** A store's variants and the products they stand for (spec 0022): admins and supervisors. */
@Controller("v1/clients/:id/stores/:storeId/mappings")
export class MappingsController {
  constructor(@Inject(MappingsService) private readonly mappings: MappingsService) {}

  @Get()
  @Can("catalog.manage")
  list(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("storeId", ParseUUIDPipe) storeId: string,
    @Query() query: unknown,
  ) {
    return this.mappings.list(auth, id, storeId, parseInput(storeMappingsQuerySchema, query));
  }

  @Post("refresh")
  @Can("catalog.manage")
  @HttpCode(202)
  async refresh(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("storeId", ParseUUIDPipe) storeId: string,
    @Body() body: unknown,
  ) {
    parseNoBody(body);
    await this.mappings.refresh(auth, id, storeId);
    return {};
  }

  @Put(":mappingId")
  @Can("catalog.manage")
  set(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("storeId", ParseUUIDPipe) storeId: string,
    @Param("mappingId", ParseUUIDPipe) mappingId: string,
    @Body() body: unknown,
  ) {
    const { skuId } = parseInput(storeMappingInputSchema, body);
    return this.mappings.set(auth, { clientId: id, storeId, mappingId, skuId });
  }
}
