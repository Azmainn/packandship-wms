import { clientCreateInputSchema, suggestClientCode } from "@pns/domain";
import {
  type ClientDetail,
  clientDetailSchema,
  clientListSchema,
  type ClientSummary,
} from "@pns/shared";
import { z } from "zod";
import { ApiFailure } from "./api";

/**
 * The client screens' pure parts (spec 0009, Screens): the URL params, the suggested
 * code, the form's field errors and the invite link. The API shapes are the shared
 * Zod schemas the API itself answers with (strict, so an extra field fails here too).
 */
export { clientDetailSchema, clientListSchema, type ClientDetail, type ClientSummary };

/** The drawer's search param: `?client=<id>` (spec 0008 AC-8). */
export const CLIENT_PARAM = "client";
export const CLIENTS_PAGE_SIZE = 50;

/** Query keys, all under the per user cache (`UserQueryScope`). */
export const clientKeys = {
  all: ["clients"] as const,
  list: (cursor: string | null) => ["clients", "list", cursor] as const,
  detail: (id: string) => ["clients", "detail", id] as const,
};

/**
 * An id from the URL, only when it is a UUID; anything else is "not available"
 * without a call. Only a lookup key: the server decides what the caller may see.
 */
export function clientIdParam(raw: string | null | undefined): string | null {
  const r = z.uuid().safeParse(raw);
  return r.success ? r.data.toLowerCase() : null;
}

/** True for the answer "not available": a `404` (out of scope, other org, missing). */
export const isNotFound = (error: unknown): boolean =>
  error instanceof ApiFailure && error.status === 404;

/**
 * What the client drawer shows for the URL's value and its lookup. A value that is not
 * a UUID and a `404` read the same, so the screen never tells "not yours" from "missing".
 */
export function drawerStateOf(
  rawId: string | null,
  lookup: { isPending: boolean; isError: boolean; error: unknown },
): "closed" | "unavailable" | "error" | "loading" | "ready" {
  if (rawId === null) return "closed";
  if (clientIdParam(rawId) === null) return "unavailable";
  if (lookup.isError) return isNotFound(lookup.error) ? "unavailable" : "error";
  return lookup.isPending ? "loading" : "ready";
}

/** The "Invite user" link from the drawer (AC-9): this client and the role Client admin. */
export function inviteLink(clientId: string): string {
  const q = new URLSearchParams({ clientId, role: "client_admin" });
  return `/users/invites?${q.toString()}`;
}

/** ASCII letters in capitals as the person types; the rest stays and the rule refuses it. */
export const codeAsTyped = (raw: string): string => raw.replace(/[a-z]+/g, (m) => m.toUpperCase());

export interface NewClientDraft {
  name: string;
  code: string;
  /** True once the person typed in the code field: the suggestion stops following. */
  codeEdited: boolean;
}

export const EMPTY_DRAFT: NewClientDraft = { name: "", code: "", codeEdited: false };

/** The draft after a change to one field (AC-8: the code follows the name until edited). */
export function draftAfter(
  draft: NewClientDraft,
  change: { field: "name" | "code"; value: string },
): NewClientDraft {
  if (change.field === "code") {
    return { ...draft, code: codeAsTyped(change.value), codeEdited: true };
  }
  return {
    ...draft,
    name: change.value,
    code: draft.codeEdited ? draft.code : (suggestClientCode(change.value) ?? ""),
  };
}

export interface NewClientErrors {
  name?: string;
  code?: string;
  /** For the whole form (a missing default warehouse, a failed call). */
  form?: string;
}

export const NAME_ERROR = "Enter a name of 1 to 120 characters on one line.";
export const CODE_ERROR =
  "Use 2 to 12 letters, digits or hyphens, starting and ending with a letter or a digit.";
export const CODE_TAKEN_ERROR = "This code is already used by another client.";

/** The same rule the API holds, checked before the call; empty when the draft passes. */
export function draftErrors(draft: Pick<NewClientDraft, "name" | "code">): NewClientErrors {
  const r = clientCreateInputSchema.safeParse({ name: draft.name, code: draft.code });
  if (r.success) return {};
  const fields = new Set(r.error.issues.map((i) => String(i.path[0] ?? "")));
  return {
    ...(fields.has("name") ? { name: NAME_ERROR } : {}),
    ...(fields.has("code") ? { code: CODE_ERROR } : {}),
  };
}

const issuesSchema = z.object({
  issues: z.array(z.object({ path: z.string() })),
});

/**
 * A refused create, mapped to the field it names (AC-8): `422 VALIDATION_FAILED` by
 * its issue paths, `409 CLIENT_CODE_TAKEN` under Code, anything else (409
 * `DEFAULT_WAREHOUSE_MISSING`, 403, a network failure) for the whole form.
 */
export function createErrors(error: unknown): NewClientErrors {
  if (error instanceof ApiFailure) {
    if (error.status === 409 && error.code === "CLIENT_CODE_TAKEN")
      return { code: CODE_TAKEN_ERROR };
    if (error.status === 422 && error.code === "VALIDATION_FAILED") {
      const parsed = issuesSchema.safeParse(error.details);
      const paths = new Set(parsed.success ? parsed.data.issues.map((i) => i.path) : []);
      const out: NewClientErrors = {
        ...(paths.has("name") ? { name: NAME_ERROR } : {}),
        ...(paths.has("code") ? { code: CODE_ERROR } : {}),
      };
      return out.name || out.code ? out : { form: error.message };
    }
    if (error.status === 429)
      return { form: "Too many attempts. Wait a few minutes and try again." };
    return { form: error.message };
  }
  return { form: "Something went wrong. Try again." };
}

/** The roles that are given clients; the invite form offers them and the URL may prefill them. */
export const CLIENT_ROLES = ["client_admin", "client_viewer"] as const;
export const isClientRole = (role: string): boolean =>
  (CLIENT_ROLES as readonly string[]).includes(role);

/**
 * What the invite form opens with when it came from a client's drawer (AC-9): the
 * `clientId` and `role` params, kept only when the client is in the caller's invite
 * options AND the role is one the form offers. Otherwise null: the form opens as
 * usual. Only a prefill; the server checks the invite again.
 */
export function invitePrefill(
  params: { clientId: string | null; role: string | null },
  allowed: { roles: readonly string[]; clientIds: readonly string[] },
): { role: string; clientId: string } | null {
  const clientId = clientIdParam(params.clientId);
  const role = params.role;
  if (!clientId || !role) return null;
  if (!allowed.roles.includes(role)) return null;
  if (!isClientRole(role)) return null;
  const match = allowed.clientIds.find((id) => id.toLowerCase() === clientId);
  return match ? { role, clientId: match } : null;
}

const NONE: ReadonlySet<string> = new Set();

/**
 * The invite form's role and ticks: the person's own choice where they made one (null
 * until then), else the URL's prefill, else the default role with nothing ticked.
 */
export function inviteSelection(
  choice: { role: string | null; picked: ReadonlySet<string> | null },
  prefill: { role: string; clientId: string } | null,
  defaultRole: string,
): { role: string; picked: ReadonlySet<string> } {
  return {
    role: choice.role ?? prefill?.role ?? defaultRole,
    picked: choice.picked ?? (prefill && choice.role === null ? new Set([prefill.clientId]) : NONE),
  };
}

/** The ticks after a role change: kept between two client roles (same list), else cleared. */
export function picksAfterRole(
  from: string,
  to: string,
  picked: ReadonlySet<string>,
): ReadonlySet<string> {
  return isClientRole(from) && isClientRole(to) ? picked : NONE;
}
