import { clientCreateInputSchema, suggestClientCode } from "@pns/domain/browser";
import {
  type ClientDetail,
  clientDetailSchema,
  clientListSchema,
  type ClientSummary,
} from "@pns/shared/clients";
import { z } from "zod";
import { ApiFailure, messageOf } from "./api";

/**
 * The client screens' pure parts (spec 0009, Screens): the URL params, the suggested
 * code and the form's field errors. The API shapes are the shared Zod schemas the API
 * itself answers with (a field they do not name is dropped).
 */
export { clientDetailSchema, clientListSchema, type ClientDetail, type ClientSummary };

/** The drawer's search param: `?client=<id>` (spec 0008 AC-8). */
export const CLIENT_PARAM = "client";

/** Query keys, all under the per user cache (`UserQueryScope`). */
export const clientKeys = {
  all: ["clients"] as const,
  lists: ["clients", "list"] as const,
  detail: (id: string) => ["clients", "detail", id] as const,
};

/** ASCII letters in capitals as the person types; the rest stays and the rule refuses it. */
const codeAsTyped = (raw: string): string => raw.replace(/[a-z]+/g, (m) => m.toUpperCase());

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
  }
  return { form: messageOf(error) };
}
