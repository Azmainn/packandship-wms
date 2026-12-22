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

/**
 * Browser calls to the API, through the same origin proxy (`/api/*`). The browser
 * sends the session cookie and the `Origin` / `Sec-Fetch-Site` headers the API's
 * CSRF guard checks. Returns the parsed body, or throws `ApiFailure`.
 */
export async function api<T>(
  path: string,
  init: { method?: "GET" | "POST"; body?: unknown; schema: z.ZodType<T> },
): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: init.body === undefined ? {} : { "content-type": "application/json" },
    body: init.body === undefined ? null : JSON.stringify(init.body),
    credentials: "same-origin",
    cache: "no-store",
  });
  const raw: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const e = errorSchema.safeParse(raw);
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
