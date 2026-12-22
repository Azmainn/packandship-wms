import { type ArgumentsHost, Catch, HttpException, Logger } from "@nestjs/common";
import { SentryGlobalFilter } from "@sentry/nestjs/setup";
import type { Response } from "express";
import { ApiError } from "./errors";

const CODES: Record<number, string> = {
  400: "BAD_REQUEST",
  404: "NOT_FOUND",
  413: "PAYLOAD_TOO_LARGE",
};

/** The same error in our shape; `null` when it is not a client's mistake. */
function toApiError(exception: unknown): HttpException | null {
  if (exception instanceof ApiError) return exception;
  // Nest's own errors, and those of the body parser (`status`, not an HttpException).
  const status =
    exception instanceof HttpException
      ? exception.getStatus()
      : (exception as { status?: unknown } | null)?.status;
  if (typeof status !== "number" || status < 400 || status > 499) return null;
  const message =
    status === 404
      ? "Not found"
      : status === 413
        ? "The request is too large"
        : "The request is not valid";
  return new ApiError(status, CODES[status] ?? `HTTP_${status}`, message);
}

/**
 * Every error answers `{ code, message, details? }` (CLAUDE.md conventions); only the
 * health check keeps its own list of what is down. Unexpected
 * ones go to the log, and to Sentry when it is started (spec 0007, AC-9); their answer
 * says nothing about the cause.
 */
@Catch()
export class ApiErrorFilter extends SentryGlobalFilter {
  readonly #log = new Logger("ExceptionsHandler");

  override catch(exception: unknown, host: ArgumentsHost): void {
    super.catch(toApiError(exception) ?? exception, host);
  }

  override handleUnknownError(exception: unknown, host: ArgumentsHost): void {
    this.#log.error(exception);
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) res.end();
    else res.status(500).json({ code: "INTERNAL_ERROR", message: "Something went wrong" });
  }
}
