import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  PayloadTooLargeException,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { IMPORT_FILE_BYTES_MAX } from "@pns/shared";
import { ApiError } from "../common/errors";

/**
 * Reads the one file of the upload into memory (spec 0025), after the guards let the caller in.
 * It stops reading at the limit, before anything is parsed.
 */
@Injectable()
export class CsvUploadInterceptor extends FileInterceptor("file", {
  limits: { fileSize: IMPORT_FILE_BYTES_MAX, files: 1, fields: 5, parts: 6 },
  defParamCharset: "utf8",
}) {
  override async intercept(context: ExecutionContext, next: CallHandler) {
    try {
      return await super.intercept(context, next);
    } catch (error) {
      if (!(error instanceof PayloadTooLargeException)) throw error;
      throw new ApiError(
        413,
        "FILE_TOO_LARGE",
        `A file holds at most ${IMPORT_FILE_BYTES_MAX / 1024 / 1024} MB`,
      );
    }
  }
}
