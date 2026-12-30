import type { Action } from "@pns/domain";
import type { Me } from "@pns/shared";
import { z } from "zod";
import { formIsOpen } from "./open-form";
import { drawnFor, SIGNED_IN_AS, SIGNED_IN_AS_ANOTHER, startAfresh } from "./signed-in-as";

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
    /** An earlier try of the same write got no clear answer, so it may have been saved. */
    public readonly afterUnclear = false,
  ) {
    super(message);
  }
}

/**
 * True when what a query loaded stays on screen: a refresh that failed never hides it,
 * unless the answer was "not allowed" or "not found", because then it is no longer
 * theirs to see. Lists and drawers share this rule.
 */
export const keepsLoaded = (q: { data?: unknown; error: unknown }): boolean =>
  q.data !== undefined &&
  !(q.error instanceof ApiFailure && (q.error.status === 403 || q.error.status === 404));

/** How long the browser waits for an answer before it gives up. */
const TIMEOUT_MS = 30_000;

/**
 * No answer in time. For a write this means "unknown", never "failed": the server may
 * still have done it (CLAUDE.md rule 5), so the message says to look before repeating.
 */
export class ApiTimeout extends Error {
  constructor(
    public readonly write: boolean,
    unsure?: string,
  ) {
    super(
      write
        ? (unsure ??
            "No answer came back, so this may or may not have gone through. Reload the page to check before you try again.")
        : "This took too long. Try again.",
    );
  }
}

/**
 * "You are no longer signed in": ours (`session.guard.ts`), and Better Auth's own for a
 * session that is gone. No sign in step answers with any of these.
 */
const SIGNED_OUT = new Set(["UNAUTHENTICATED", "SESSION_EXPIRED", "UNAUTHORIZED"]);
const ENDED_DURING_WRITE =
  "Your session has ended, so nothing was saved. Sign in again in a new tab, then come back here and send this again.";

/** The same after an earlier try with no clear answer: that one may have been saved. */
const ENDED_AFTER_UNCLEAR =
  "Your session has ended. Sign in again in a new tab, then come back here and check what was saved before you send this again.";
/**
 * The writes whose last answer was not clear (none in time, a lost connection, a fault of the
 * server's own): by the idempotency key when there is one, for then a repeat has the same,
 * else by method and path. One that is saved takes its mark away; a refusal does
 * not, for it says nothing about the try before it. Kept in this tab's memory.
 */
const unclearWrites = new Set<string>();
const writeKey = (method: string, path: string, idempotencyKey: string | undefined) =>
  idempotencyKey ?? `${method} ${path}`;

/** True for the answer that the session has ended. */
export const isSignedOut = (error: unknown): boolean =>
  error instanceof ApiFailure && error.status === 401 && SIGNED_OUT.has(error.code);

/** The same, when an earlier try may have been saved: then not even "not saved" is true. */
export const endedAfterUnclear = (error: unknown): boolean =>
  isSignedOut(error) && (error as ApiFailure).afterUnclear;

const ENDED_DURING_READ =
  "Your session has ended. Sign in again in a new tab, then come back here and try again.";

/**
 * Browser calls to the API, through the same origin proxy (`/api/*`). The browser
 * sends the session cookie and the `Origin` / `Sec-Fetch-Site` headers the API's
 * CSRF guard checks. Returns the parsed body, or throws `ApiFailure` or `ApiTimeout`.
 * When the session has ended, a read opens the sign in page (no Retry could work); a
 * write stays, so what the user typed is not lost, and so does a read while a form is open
 * (`useOpenForm`), whoever started it. When someone else has signed in meanwhile, the server
 * refuses the call and the page starts afresh (`signed-in-as.ts`): it then never settles.
 */
export async function api<T>(path: string, init: ApiCall<T>): Promise<T> {
  const method = init.method ?? (init.body === undefined ? "GET" : "POST");
  if (method === "GET" || init.readOnly) return call(path, method, false, init);
  const key = writeKey(method, path, init.idempotencyKey);
  try {
    const saved = await call(path, method, true, init);
    unclearWrites.delete(key);
    return saved;
  } catch (error) {
    if (!(error instanceof ApiFailure) || error.status >= 500) unclearWrites.add(key);
    throw error;
  }
}

interface ApiCall<T> {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Sent as JSON, but for a `FormData`, which carries a file. */
  body?: unknown;
  /** The answer is a file, for a schema of a `Blob`. A refusal is still read as JSON. */
  file?: true;
  /** Longer than usual, for a file that has to be sent first. */
  timeoutMs?: number;
  schema: z.ZodType<T>;
  /** A POST that changes nothing (it keeps a token out of the URL). */
  readOnly?: boolean;
  /** What to say when a write gets no answer, where reloading is the wrong advice. */
  unsure?: string;
  /**
   * For a command that changes money or stock: `ConfirmDialog` makes one per opening.
   * The same key on a retry, so the server runs the command once.
   */
  idempotencyKey?: string;
}

async function call<T>(path: string, method: string, write: boolean, init: ApiCall<T>): Promise<T> {
  const formWasOpen = formIsOpen();
  const orTimeout = (error: unknown): never => {
    if (error instanceof DOMException && error.name === "TimeoutError")
      throw new ApiTimeout(write, init.unsure);
    throw error;
  };
  const person = drawnFor();
  const { body } = init;
  // The browser names the content type of a form itself, with the mark between its parts.
  const form = body instanceof FormData ? body : null;
  const res = await fetch(path, {
    method,
    headers: {
      ...(person ? { [SIGNED_IN_AS]: person } : {}),
      ...(body === undefined || form ? {} : { "content-type": "application/json" }),
      ...(init.idempotencyKey ? { "idempotency-key": init.idempotencyKey } : {}),
    },
    body: form ?? (body === undefined ? null : JSON.stringify(body)),
    credentials: "same-origin",
    cache: "no-store",
    signal: AbortSignal.timeout(init.timeoutMs ?? TIMEOUT_MS),
  }).catch(orTimeout);
  // An answer that is not JSON reads as null; one that stops halfway is a timeout.
  const raw: unknown = await (res.ok && init.file ? res.blob() : res.json()).catch(
    (error: unknown) => (error instanceof SyntaxError ? null : orTimeout(error)),
  );
  if (!res.ok) {
    const e = errorSchema.safeParse(raw);
    if (e.success && e.data.code === SIGNED_IN_AS_ANOTHER) {
      startAfresh();
      // The page is leaving. Nobody is told that this failed: it is not theirs to know.
      return new Promise<never>(() => undefined);
    }
    const signedOut = res.status === 401 && e.success && SIGNED_OUT.has(e.data.code ?? "");
    const afterUnclear = write && unclearWrites.has(writeKey(method, path, init.idempotencyKey));
    const stays = signedOut && !write && (formWasOpen || formIsOpen());
    if (signedOut && !write && !stays) window.location.replace("/sign-in");
    throw new ApiFailure(
      res.status,
      (e.success && e.data.code) || `HTTP_${res.status}`,
      (signedOut && write && (afterUnclear ? ENDED_AFTER_UNCLEAR : ENDED_DURING_WRITE)) ||
        (stays && ENDED_DURING_READ) ||
        (e.success && e.data.message) ||
        "Something went wrong. Try again.",
      e.success ? e.data.details : undefined,
      afterUnclear,
    );
  }
  return init.schema.parse(raw);
}

/** A friendly line for a failed call, for the form's error text. */
export function messageOf(error: unknown): string {
  if (error instanceof ApiFailure) {
    // Our own invite limits say what to do; the sign in limits only say "too many".
    if (error.status === 429 && error.code !== "TOO_MANY_INVITES")
      return "Too many attempts. Wait a few minutes and try again.";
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

/** True when the signed in role holds `action`. Only hides UI: the server checks again. */
export const meCan = (me: Pick<Me, "permissions">, action: Action): boolean =>
  me.permissions.includes(action);
