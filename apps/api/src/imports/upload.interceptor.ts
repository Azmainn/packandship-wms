import {
  type CallHandler,
  type ExecutionContext,
  HttpException,
  Injectable,
  PayloadTooLargeException,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { IMPORT_FILE_BYTES_MAX } from "@pns/shared";
import type { Request } from "express";
import { finalize } from "rxjs";
import { ApiError } from "../common/errors";

/** Each upload holds its file and all its cells in memory until it is answered. */
const UPLOADS_MAX = 2;

/**
 * Reads the one file of the upload into memory (spec 0025), after the guards let the caller in.
 * It takes a few uploads at a time and turns the next away before reading it. It stops reading
 * at the limit, before anything is parsed.
 */
@Injectable()
export class CsvUploadInterceptor extends FileInterceptor("file", {
  limits: { fileSize: IMPORT_FILE_BYTES_MAX, files: 1, fields: 5, parts: 6 },
  defParamCharset: "utf8",
}) {
  /** Nest makes one of these for the route, so it counts for the whole process. */
  #uploads = 0;

  override async intercept(context: ExecutionContext, next: CallHandler) {
    if (this.#uploads >= UPLOADS_MAX) {
      throw new ApiError(
        429,
        "TOO_MANY_UPLOADS",
        "Other files are being uploaded right now. Try again in a moment",
      );
    }
    this.#uploads += 1;
    const release = () => {
      this.#uploads -= 1;
    };
    try {
      const answer = await super.intercept(context, next);
      // Not before the route has answered: until then the file is in memory.
      return answer.pipe(finalize(release));
    } catch (error) {
      release();
      if (error instanceof PayloadTooLargeException) {
        throw new ApiError(
          413,
          "FILE_TOO_LARGE",
          `A file holds at most ${IMPORT_FILE_BYTES_MAX / 1024 / 1024} MB`,
        );
      }
      // A closed tab or a lost connection is no fault of ours, and nobody reads this answer.
      const { destroyed } = context.switchToHttp().getRequest<Request>();
      if (destroyed && !(error instanceof HttpException)) {
        throw new ApiError(400, "UPLOAD_ABORTED", "The upload was cut off");
      }
      throw error;
    }
  }
}
