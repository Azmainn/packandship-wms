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
import { skuCreateInputSchema, skuEditInputSchema } from "@pns/domain";
import { z } from "zod";
import { Can } from "../auth/decorators";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { pageQuerySchema } from "../common/cursor";
import { parseInput } from "../common/errors";
import { SkusService } from "./skus.service";

const listQuerySchema = pageQuerySchema.extend({
  clientId: z.uuid().optional(),
  // Postgres text cannot hold NUL; an empty search is no search.
  q: z
    .string()
    .trim()
    .max(100)
    .refine((q) => !q.includes("\0"))
    .optional(),
});

/** Products (spec 0014): every role reads those in its scope, admins and supervisors write. */
@Controller("v1/skus")
export class SkusController {
  constructor(@Inject(SkusService) private readonly skus: SkusService) {}

  @Post()
  @Can("catalog.manage")
  @HttpCode(201)
  create(@CurrentAuth() auth: RequestAuth, @Body() body: unknown) {
    return this.skus.create(auth, parseInput(skuCreateInputSchema, body));
  }

  @Get()
  @Can("stock.read")
  list(@CurrentAuth() auth: RequestAuth, @Query() query: unknown) {
    return this.skus.list(auth, parseInput(listQuerySchema, query));
  }

  @Get(":id")
  @Can("stock.read")
  get(@CurrentAuth() auth: RequestAuth, @Param("id", ParseUUIDPipe) id: string) {
    return this.skus.get(auth, id);
  }

  @Patch(":id")
  @Can("catalog.manage")
  edit(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.skus.edit(auth, id, parseInput(skuEditInputSchema, body));
  }
}
