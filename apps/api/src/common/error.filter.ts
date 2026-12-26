import {
  type ArgumentsHost,
  Catch,
  HttpException,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import { SentryGlobalFilter } from "@sentry/nestjs/setup";
import type { Response } from "express";
import { withoutQueryValues } from "../observability/query-error";
import { ApiError } from "./errors";

const ANSWERS: Record<number, [code: string, message: string]> = {
  401: ["UNAUTHENTICATED", "Sign in to continue"],
  403: ["FORBIDDEN", "Not allowed"],
  404: ["NOT_FOUND", "Not found"],
  413: ["PAYLOAD_TOO_LARGE", "The request is too large"],
  429: ["TOO_MANY_REQUESTS", "Too many requests. Try again later."],
};

/**
 * The status of an error that is the caller's mistake: one of Nest's, the body parser's
 * (they carry `expose` and `type`) or a path that can't be decoded. Not every error with
 * a `status`: an HTTP client's error has one too, and that is our problem to look at.
 */
function callersMistake(exception: unknown): number | null {
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    return status < 500 ? status : null;
  }
  if (exception instanceof URIError) return 400;
  const e = exception as { status?: unknown; expose?: unknown; type?: unknown } | null;
  const parser = e?.expose === true && typeof e.type === "string";
  return parser && typeof e.status === "number" ? e.status : null;
}

/** The health check's own answer: the list of what is down. */
const isHealthAnswer = (e: unknown): boolean => {
  const body = e instanceof ServiceUnavailableException ? e.getResponse() : null;
  return typeof body === "object" && body !== null && "info" in body;
};

/**
 * Every error answers `{ code, message, details? }` (CLAUDE.md conventions); only the
 * health check keeps its own answer. A value that fails our own rules is a 422 naming the
 * field (`parseInput`); a request that can't be read at all, such as a path id that is no
 * UUID, is a 400. Unexpected errors go to the log, and to Sentry when it is started (spec
 * 0007, AC-9); their answer says nothing about the cause.
 */
@Catch()
export class ApiErrorFilter extends SentryGlobalFilter {
  readonly #log = new Logger("ExceptionsHandler");

  override catch(exception: unknown, host: ArgumentsHost): void {
    // First of all: Sentry and the log both make text of it below. What the caller is told is
    // still decided by the exception itself.
    const cleaned = withoutQueryValues(exception);
    if (exception instanceof ApiError || isHealthAnswer(exception)) {
      super.catch(exception, host);
      return;
    }
    const status = callersMistake(exception);
    if (status !== null) {
      const [code, message] = ANSWERS[status] ?? ["BAD_REQUEST", "The request is not valid"];
      super.catch(new ApiError(status, code, message), host);
      return;
    }
    // Sentry skips every HttpException, so a 5xx one is wrapped: nobody planned it.
    super.catch(
      cleaned instanceof HttpException ? new Error(cleaned.message, { cause: cleaned }) : cleaned,
      host,
    );
  }

  override handleUnknownError(exception: unknown, host: ArgumentsHost): void {
    this.#log.error(exception);
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) res.end();
    else res.status(500).json({ code: "INTERNAL_ERROR", message: "Something went wrong" });
  }
}
