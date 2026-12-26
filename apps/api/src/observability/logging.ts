import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ConfigService } from "@nestjs/config";
import { releaseOf } from "@pns/shared";
import type { Params } from "nestjs-pino";
import type { ApiEnv } from "../config/env";
import { chainOf, sqlStateOf, withoutQueryValues } from "./query-error";
import { redact, redactText } from "./redact";
import { scrubText } from "./scrub";
import type { LoggerOptions } from "pino";
import { pinoHttp, type HttpLogger, type Options } from "pino-http";

/**
 * Keys whose values never reach a log line (spec 0007, AC-8; CLAUDE.md rule 12),
 * at the top level and one level down. Requests are logged through the serializers
 * below, which keep no headers or bodies at all; this list is the second line, for
 * objects code passes to the logger. Deeper fields: `scrubbedDestination`.
 */
const REDACTED_KEYS = [
  "authorization",
  "cookie",
  "cookies",
  "password",
  "newPassword",
  "currentPassword",
  "token",
  "secret",
  "apiKey",
  "accessToken",
  "refreshToken",
  "backupCode",
  "totpCode",
  "email",
  "phone",
  "address1",
  "address2",
  "postalCode",
  "ship_to",
  "shipTo",
] as const;

const REDACT_PATHS: string[] = [
  ...REDACTED_KEYS.flatMap((k) => [k, `*.${k}`]),
  '["set-cookie"]',
  '*["set-cookie"]',
];

/** Path only: query strings can carry tokens (invite and reset links use the fragment, but be safe). */
const pathOf = (url: string | undefined): string => (url ?? "").split("?")[0] ?? "";

/** What pino hands our serializer: the error, or its own copy with the error in `raw`. */
interface LoggedError {
  type?: string;
  message?: string;
  stack?: string;
  raw?: unknown;
}

/** The error as it is logged. The values of a failed query are taken out before it is text. */
function loggedError(err: LoggedError) {
  const error = withoutQueryValues(err.raw ?? err);
  const chain = chainOf(error);
  const message = chain[0]?.message ?? err.message;
  const stack = chain[0] ? chain.map((e) => e.stack).join("\ncaused by: ") : err.stack;
  return {
    type: err.type ?? chain[0]?.constructor.name,
    /** The SQLSTATE of a failed query, such as 23505. */
    code: sqlStateOf(error),
    message: message === undefined ? undefined : scrubText(message),
    stack: stack === undefined ? undefined : scrubText(stack),
  };
}

/**
 * What was handed to the logger, with its error cleaned. Pino copies the error's message into
 * `msg` before any serializer runs, so that is too late.
 */
function cleanedArgument(arg: unknown): unknown {
  if (arg instanceof Error) return withoutQueryValues(arg);
  if (typeof arg !== "object" || arg === null || !("err" in arg)) return arg;
  const err = withoutQueryValues(arg.err);
  return err === arg.err ? arg : { ...arg, err };
}

const REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;

/** Pino and pino-http settings shared by the API and its tests. */
export function pinoHttpOptions(
  level: string,
  release: { deployEnv: string; commit: string | null },
): Options & LoggerOptions {
  return {
    level,
    base: { env: release.deployEnv, commit: release.commit },
    redact: { paths: REDACT_PATHS, censor: "[redacted]" },
    messageKey: "msg",
    hooks: {
      logMethod(args, method) {
        method.apply(this, args.map(cleanedArgument) as typeof args);
      },
    },
    genReqId: (req: IncomingMessage, res: ServerResponse) => {
      const given = req.headers["x-request-id"];
      const id = typeof given === "string" && REQUEST_ID.test(given) ? given : randomUUID();
      res.setHeader("x-request-id", id);
      return id;
    },
    serializers: {
      req: (req: { id?: unknown; method?: string; url?: string }) => ({
        id: req.id,
        method: req.method,
        path: pathOf(req.url),
      }),
      res: (res: { statusCode?: number }) => ({ status: res.statusCode }),
      // Query parameter values and emails never reach the log (DrizzleQueryError).
      err: loggedError,
    },
    customLogLevel: (_req, res, err) =>
      err || res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "info",
  };
}

/**
 * The last line of defence (spec 0007, AC-8): every JSON log line is parsed and
 * redacted (`redact`: by field name at any depth, and inside every string) before it is
 * written. Messages can reach pino
 * by paths no serializer sees (pino copies an error's raw message into `msg`), so
 * the scrub runs on the finished line, not on the arguments.
 */
export function scrubbedDestination(target: NodeJS.WritableStream = process.stdout): Writable {
  return new Writable({
    write(chunk: Buffer, _enc, done) {
      const out = chunk
        .toString("utf8")
        .split("\n")
        .map((line) => {
          if (!line) return line;
          try {
            return JSON.stringify(redact(JSON.parse(line)));
          } catch {
            return redactText(line);
          }
        })
        .join("\n");
      target.write(out, () => done());
    },
  });
}

export interface LogSettings {
  LOG_LEVEL: string;
  deployEnv: string;
  commit: string | null;
}

/**
 * `LoggerModule.forRoot` params. The request logger itself is mounted by
 * `configureApp` before Better Auth (`requestLogger`), so sign in requests are logged
 * too; `useExisting` makes Nest's logger reuse that request's child logger.
 */
export function loggerParams(env: LogSettings): Params {
  return {
    pinoHttp: [
      pinoHttpOptions(env.LOG_LEVEL, { deployEnv: env.deployEnv, commit: env.commit }),
      scrubbedDestination(),
    ],
    useExisting: true,
  };
}

/** The pino-http middleware for every request, `/api/auth/*` included. */
export function requestLogger(env: LogSettings): HttpLogger {
  return pinoHttp(
    pinoHttpOptions(env.LOG_LEVEL, { deployEnv: env.deployEnv, commit: env.commit }),
    scrubbedDestination(),
  );
}

/** Log settings from the validated API env. */
export function logSettings(config: ConfigService<ApiEnv, true>): LogSettings {
  return {
    LOG_LEVEL: config.get("LOG_LEVEL", { infer: true }),
    ...releaseOf({
      DEPLOY_ENV: config.get("DEPLOY_ENV", { infer: true }),
      RENDER_GIT_COMMIT: config.get("RENDER_GIT_COMMIT", { infer: true }),
    }),
  };
}
