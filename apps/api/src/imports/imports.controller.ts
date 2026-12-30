import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import {
  importMappingInputSchema,
  importRowsQuerySchema,
  importUploadInputSchema,
} from "@pns/shared";
import type { Response } from "express";
import { Can } from "../auth/decorators";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { ApiError, parseInput } from "../common/errors";
import { idempotencyKey, IDEMPOTENCY_KEY_HEADER } from "../common/idempotency-key";
import { ImportsService, type UploadedCsv } from "./imports.service";
import { CsvUploadInterceptor } from "./upload.interceptor";

const CSV = "text/csv; charset=utf-8";

/** Order files (spec 0025): whoever may enter orders may import them. */
@Controller("v1/imports")
export class ImportsController {
  constructor(@Inject(ImportsService) private readonly imports: ImportsService) {}

  /** 201 for a new import, 200 for the one this file made before. */
  @Post()
  @Can("orders.create")
  @UseInterceptors(CsvUploadInterceptor)
  async upload(
    @CurrentAuth() auth: RequestAuth,
    @Body() body: unknown,
    @UploadedFile() file: UploadedCsv | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { clientId } = parseInput(importUploadInputSchema, { ...(body as object | undefined) });
    if (!file) {
      throw new ApiError(422, "VALIDATION_FAILED", "Some fields are missing or invalid", {
        issues: [{ path: "file", code: "invalid_type" }],
      });
    }
    const { job, created } = await this.imports.upload(auth, clientId, file);
    res.status(created ? 201 : 200);
    return job;
  }

  /** Before `:id`, which would take the name for an id. */
  @Get("template.csv")
  @Can("orders.create")
  @Header("content-type", CSV)
  @Header("content-disposition", 'attachment; filename="orders-template.csv"')
  template() {
    return this.imports.template();
  }

  @Get(":id")
  @Can("orders.create")
  get(@CurrentAuth() auth: RequestAuth, @Param("id", ParseUUIDPipe) id: string) {
    return this.imports.get(auth, id);
  }

  @Get(":id/rows")
  @Can("orders.create")
  rows(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Query() query: unknown,
  ) {
    return this.imports.rows(auth, id, parseInput(importRowsQuerySchema, query));
  }

  @Put(":id/mapping")
  @Can("orders.create")
  setMapping(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const { mapping } = parseInput(importMappingInputSchema, body);
    return this.imports.setMapping(auth, id, mapping);
  }

  /** The key is asked for but not kept: the import's status lets it start only once. */
  @Post(":id/start")
  @HttpCode(200)
  @Can("orders.create")
  start(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Headers(IDEMPOTENCY_KEY_HEADER) key: unknown,
  ) {
    idempotencyKey(key);
    return this.imports.start(auth, id);
  }

  @Get(":id/errors.csv")
  @Can("orders.create")
  async errors(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const file = await this.imports.errorFile(auth, id);
    // Not as `@Header`: a 404 or 410 would be saved as a file too.
    res.setHeader("content-type", CSV);
    res.setHeader("content-disposition", 'attachment; filename="import-errors.csv"');
    return file;
  }
}
