import * as Sentry from "@sentry/nestjs";
import type { ErrorEvent, EventHint, NodeOptions } from "@sentry/nestjs";
import { releaseOf, type DeployEnv } from "@pns/shared";
import { chainOf, quotesQueryValues, withoutQueryValues } from "./query-error";
import { isSensitiveKey, redactText } from "./redact";

/**
 * A failed query's error that did not pass the error filter first: Sentry has read its text already,
 * and may have taken a line of a value for a frame. The messages are written again from the
 * cleaned errors, and the frames go. An error whose text quotes no value keeps both.
 */
function dropReadValues(event: ErrorEvent, original: unknown): void {
  const quoted = quotesQueryValues(original);
  const chain = chainOf(withoutQueryValues(original));
  if (!quoted) return;
  const values = event.exception?.values ?? [];
  // Sentry lists the innermost cause first and the error itself last.
  values.forEach((ex, i) => {
    ex.value = chain[values.length - 1 - i]?.message ?? "[redacted]";
    delete ex.stacktrace;
  });
  if (event.message) event.message = "[redacted]";
}

/** Remove anything that could hold a secret or customer details (spec 0007, AC-9). */
export function scrubEvent<E extends ErrorEvent>(event: E, hint?: EventHint): E {
  dropReadValues(event, hint?.originalException);
  if (event.request) {
    const { method, url } = event.request;
    event.request = {
      ...(method ? { method } : {}),
      ...(url ? { url: url.split("?")[0] ?? "" } : {}),
    };
  }
  delete event.user;
  delete event.extra;
  delete event.breadcrumbs;
  for (const [key, value] of Object.entries(event.tags ?? {})) {
    if (isSensitiveKey(key)) event.tags![key] = "[redacted]";
    else if (typeof value === "string") event.tags![key] = redactText(value);
  }
  if (event.message) event.message = redactText(event.message);
  for (const ex of event.exception?.values ?? []) {
    if (ex.value) ex.value = redactText(ex.value);
    for (const frame of ex.stacktrace?.frames ?? []) delete frame.vars;
  }
  return event;
}

/**
 * Starts Sentry when `SENTRY_DSN` is set; otherwise errors are only logged. No
 * default PII, and no tracing, so the 512 MB instance carries no span buffers. Call
 * before the Nest app is created.
 */
export function initSentry(
  env: {
    SENTRY_DSN?: string | undefined;
    DEPLOY_ENV: DeployEnv;
    RENDER_GIT_COMMIT?: string | undefined;
  },
  /** Tests pass a transport that records instead of sending. */
  overrides: Pick<NodeOptions, "transport"> = {},
): boolean {
  if (!env.SENTRY_DSN) return false;
  const { deployEnv, commit } = releaseOf(env);
  Sentry.init({
    dsn: env.SENTRY_DSN,
    environment: deployEnv,
    release: commit ?? undefined,
    // Sentry 11's data controls: no user, cookies, headers, bodies, query strings,
    // SQL values or local variables (spec 0007, AC-9).
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      stackFrameVariables: false,
      frameContextLines: 0,
    },
    includeServerName: false,
    tracesSampleRate: 0,
    maxBreadcrumbs: 0,
    beforeSend: (event, hint) => scrubEvent(event, hint),
    ...overrides,
  });
  return true;
}

/** Reports a message to Sentry (no-op when it isn't started). Used for dead letters. */
export function reportToSentry(message: string, context: Record<string, unknown>): void {
  Sentry.captureMessage(message, { level: "error", tags: pickTags(context) });
}

/** Only short scalar values become tags; anything else is dropped. */
function pickTags(context: Record<string, unknown>): Record<string, string> {
  const tags: Record<string, string> = {};
  for (const [k, v] of Object.entries(context)) {
    if (
      (typeof v === "string" && v.length <= 200) ||
      typeof v === "number" ||
      typeof v === "boolean"
    ) {
      tags[k] = String(v);
    }
  }
  return tags;
}
