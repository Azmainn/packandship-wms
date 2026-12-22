import type { Action } from "@pns/domain";
import { z } from "zod";

/** Every API error body, ours and Better Auth's: `{ code, message }`. */
const errorSchema = z.object({
  code: z.string().optional(),
  message: z.string().optional(),
  details: z.unknown().optional(),
});

export class ApiFailure extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    /** The body's `details`, unparsed: read it with a Zod schema (field errors, say). */
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

/** How long the browser waits for an answer before it gives up. */
const TIMEOUT_MS = 30_000;

/**
 * No answer in time. For a write this means "unknown", never "failed": the server may
 * still have done it (CLAUDE.md rule 5), so the message says to look before repeating.
 */
export class ApiTimeout extends Error {
  constructor(public readonly write: boolean) {
    super(
      write
        ? "No answer came back, so this may or may not have gone through. Reload the page to check before you try again."
        : "This took too long. Try again.",
    );
  }
}

/** The API's own "you are no longer signed in" (`session.guard.ts`). */
const SIGNED_OUT = new Set(["UNAUTHENTICATED", "SESSION_EXPIRED"]);

/**
 * Browser calls to the API, through the same origin proxy (`/api/*`). The browser
 * sends the session cookie and the `Origin` / `Sec-Fetch-Site` headers the API's
 * CSRF guard checks. Returns the parsed body, or throws `ApiFailure` or `ApiTimeout`.
 * When the session has ended it also opens the sign in page: no Retry could work.
 */
export async function api<T>(
  path: string,
  init: { method?: "GET" | "POST"; body?: unknown; schema: z.ZodType<T> },
): Promise<T> {
  const method = init.method ?? (init.body === undefined ? "GET" : "POST");
  const orTimeout = (error: unknown): never => {
    if (error instanceof DOMException && error.name === "TimeoutError")
      throw new ApiTimeout(method !== "GET");
    throw error;
  };
  const res = await fetch(path, {
    method,
    headers: init.body === undefined ? {} : { "content-type": "application/json" },
    body: init.body === undefined ? null : JSON.stringify(init.body),
    credentials: "same-origin",
    cache: "no-store",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(orTimeout);
  // An answer that is not JSON reads as null; one that stops halfway is a timeout.
  const raw: unknown = await res
    .json()
    .catch((error: unknown) => (error instanceof SyntaxError ? null : orTimeout(error)));
  if (!res.ok) {
    const e = errorSchema.safeParse(raw);
    if (res.status === 401 && e.success && SIGNED_OUT.has(e.data.code ?? ""))
      window.location.replace("/sign-in");
    throw new ApiFailure(
      res.status,
      (e.success && e.data.code) || `HTTP_${res.status}`,
      (e.success && e.data.message) || "Something went wrong. Try again.",
      e.success ? e.data.details : undefined,
    );
  }
  return init.schema.parse(raw);
}

/** A friendly line for a failed call, for the form's error text. */
export function messageOf(error: unknown): string {
  if (error instanceof ApiFailure) {
    if (error.status === 429) return "Too many attempts. Wait a few minutes and try again.";
    return error.message;
  }
  if (error instanceof ApiTimeout) return error.message;
  return "Something went wrong. Try again.";
}

/** A text field from a form, or "" (a file input would give a File). */
export function formText(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === "string" ? v : "";
}

export const meSchema = z.object({
  id: z.string(),
  email: z.string().nullable(),
  name: z.string().nullable(),
  role: z.string(),
  orgId: z.string(),
  clientIds: z.union([z.array(z.string()), z.literal("all")]),
  mfa: z.object({ required: z.boolean(), enabled: z.boolean() }),
  /** What the server lets this role do (spec 0005). The UI hides the rest; the API decides. */
  permissions: z.array(z.string()),
  visibility: z.object({ money: z.string(), customer: z.string() }),
});
export type Me = z.infer<typeof meSchema>;

/** True when the signed in role holds `action`. Only hides UI: the server checks again. */
export const meCan = (me: Pick<Me, "permissions">, action: Action): boolean =>
  me.permissions.includes(action);

export const okSchema = z.unknown();
