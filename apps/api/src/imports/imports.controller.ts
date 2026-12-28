import {
  Body,
  Controller,
  Get,
  Header,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import {
  importMappingInputSchema,
  importRowsQuerySchema,
  importUploadInputSchema,
} from "@pns/shared";
import { Can } from "../auth/decorators";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { ApiError, parseInput } from "../common/errors";
import { ImportsService, type UploadedCsv } from "./imports.service";
import { CsvUploadInterceptor } from "./upload.interceptor";

const CSV = "text/csv; charset=utf-8";

/** Order files (spec 0025): whoever may enter orders may import them. */
@Controller("v1/imports")
export class ImportsController {
  constructor(@Inject(ImportsService) private readonly imports: ImportsService) {}

  @Post()
  @Can("orders.create")
  @UseInterceptors(CsvUploadInterceptor)
  upload(
    @CurrentAuth() auth: RequestAuth,
    @Body() body: unknown,
    @UploadedFile() file: UploadedCsv | undefined,
  ) {
    const { clientId } = parseInput(importUploadInputSchema, { ...(body as object | undefined) });
    if (!file) {
      throw new ApiError(422, "VALIDATION_FAILED", "Some fields are missing or invalid", {
        issues: [{ path: "file", code: "invalid_type" }],
      });
    }
    return this.imports.upload(auth, clientId, file);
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

  @Get(":id/errors.csv")
  @Can("orders.create")
  @Header("content-type", CSV)
  @Header("content-disposition", 'attachment; filename="import-errors.csv"')
  errors(@CurrentAuth() auth: RequestAuth, @Param("id", ParseUUIDPipe) id: string) {
    return this.imports.errorFile(auth, id);
  }
}
