import {
  CLIENT_NAME_MAX,
  CLIENT_STATUSES,
  type ClientCommand,
  clientCommandsFrom,
  clientCreateInputSchema,
  clientEditInputSchema,
  type ClientStatus,
  nextClientStatus,
  RETURN_ADDRESS_MAX,
  type ReturnAddress,
  suggestClientCode,
} from "@pns/domain/browser";
import {
  type ClientDetail,
  clientAddressChangedSchema,
  clientDetailSchema,
  clientListSchema,
  type ClientSummary,
} from "@pns/shared/clients";
import { z } from "zod";
import { ApiFailure, endedAfterUnclear, messageOf } from "./api";
import { pageUrl } from "./paged-list";

/**
 * The client screens' pure parts (specs 0009 and 0015, Screens): the URL params, the
 * suggested code, the forms' values and errors, and what a status offers. The API shapes are the shared Zod schemas the API
 * itself answers with (a field they do not name is dropped).
 */
export { clientDetailSchema, clientListSchema, type ClientDetail, type ClientSummary };

/** The drawer's search param: `?client=<id>` (spec 0008 AC-8). */
export const CLIENT_PARAM = "client";

/** The list's filter, in the URL: `/stores?q=<text>&status=<status>` (spec 0015 AC-15). */
export const SEARCH_PARAM = "q";
export const STATUS_PARAM = "status";
/** The longest search the API takes. */
export const SEARCH_MAX = 120;

export interface ClientFilter {
  q: string;
  /** Null is "All": the API then leaves archived clients out. */
  status: ClientStatus | null;
}
export const NO_FILTER: ClientFilter = { q: "", status: null };

/** The search text as the API reads it: trimmed, never longer than it accepts. */
export const searchText = (raw: string | null): string =>
  (raw ?? "").trim().slice(0, SEARCH_MAX).trim();

/** A status from the URL; anything else is "All". */
export const statusFilter = (raw: string | null): ClientStatus | null =>
  CLIENT_STATUSES.find((status) => status === raw) ?? null;

/** The URL of one page of the client list. A filter that is not set is left out. */
export function clientsUrl(cursor: string | null, { q, status }: ClientFilter): string {
  const extra = new URLSearchParams({ ...(q ? { q } : {}), ...(status ? { status } : {}) });
  const base = pageUrl("/api/v1/clients", cursor);
  return extra.size > 0 ? `${base}&${extra.toString()}` : base;
}

/** Query keys, all under the per user cache (`UserQueryScope`). */
export const clientKeys = {
  all: ["clients"] as const,
  lists: ["clients", "list"] as const,
  list: (f: ClientFilter) => ["clients", "list", f.status, f.q] as const,
  /** Under the lists, so a write that changes them asks for it again too. */
  pausedNotice: ["clients", "list", "paused-notice"] as const,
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

export const NAME_ERROR = `Enter a name of 1 to ${CLIENT_NAME_MAX} characters on one line.`;
export const CODE_ERROR =
  "Use 2 to 12 letters, digits or hyphens, starting and ending with a letter or a digit.";
export const CODE_TAKEN_ERROR = "This code is already used by another client.";
/** After a try with no clear answer: that try may be the one that took it. */
const CODE_MAYBE_YOURS_ERROR =
  "This code is already used, maybe by the client you just tried to create. Check the list first.";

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
/** The fields a `422 VALIDATION_FAILED` names. */
export function issuePaths(error: ApiFailure): string[] {
  const parsed = issuesSchema.safeParse(error.details);
  return parsed.success ? parsed.data.issues.map((i) => i.path) : [];
}

/**
 * A refused create, mapped to the field it names (AC-8): `422 VALIDATION_FAILED` by
 * its issue paths, `409 CLIENT_CODE_TAKEN` under Code, anything else (409
 * `DEFAULT_WAREHOUSE_MISSING`, 403, a network failure) for the whole form. `afterUnsure`
 * says that an earlier try of this form had no clear answer.
 */
export function createErrors(error: unknown, afterUnsure = false): NewClientErrors {
  if (error instanceof ApiFailure) {
    if (error.status === 409 && error.code === "CLIENT_CODE_TAKEN")
      return { code: afterUnsure ? CODE_MAYBE_YOURS_ERROR : CODE_TAKEN_ERROR };
    if (error.status === 422 && error.code === "VALIDATION_FAILED") {
      const paths = new Set(issuePaths(error));
      const out: NewClientErrors = {
        ...(paths.has("name") ? { name: NAME_ERROR } : {}),
        ...(paths.has("code") ? { code: CODE_ERROR } : {}),
      };
      return out.name || out.code ? out : { form: error.message };
    }
  }
  return { form: isUnsure(error) ? saveFailure(error) : messageOf(error) };
}

/** What a client's drawer offers someone who manages clients (spec 0015 AC-15). */
export type ClientAction = "edit" | ClientCommand;

/**
 * One main action and the rest of the menu, read from the domain's move table: the command
 * that moves the client on when there is one, else Edit. An archived client is only restored.
 */
export function clientActions(status: ClientStatus): {
  main: ClientAction;
  menu: readonly ClientAction[];
} {
  const commands = clientCommandsFrom(status);
  const main =
    commands.find((c) => c === "activate" || c === "resume" || c === "restore") ?? "edit";
  const all: ClientAction[] = status === "archived" ? commands : ["edit", ...commands];
  return { main, menu: all.filter((action) => action !== main) };
}

/** True when a refused command finds the client already in the status it leads to. */
export function commandLanded(command: ClientCommand, error: unknown): boolean {
  if (!(error instanceof ApiFailure) || error.code !== "CLIENT_STATUS_CONFLICT") return false;
  const now = z.object({ status: z.enum(CLIENT_STATUSES) }).safeParse(error.details);
  return (
    now.success &&
    CLIENT_STATUSES.some((from) => nextClientStatus(command, from) === now.data.status)
  );
}

export const shippingModeText = (shippingOnly: boolean): string =>
  shippingOnly ? "Shipping only" : "Stock control";

/** The setup list of an Onboarding client (spec 0015 AC-9). Nothing in it blocks Activate. */
export function setupList(
  client: Pick<ClientDetail, "returnAddress" | "userCount" | "invitedCount" | "stores">,
) {
  const channels = client.stores.filter((s) => s.channel !== "manual");
  const users = client.userCount ?? 0;
  const invited = client.invitedCount ?? 0;
  const people = [
    ...(users > 0 ? [`${users} ${users === 1 ? "user" : "users"}`] : []),
    ...(invited > 0 ? [`${invited} invited`] : []),
  ];
  return {
    returnAddress: client.returnAddress
      ? "Added"
      : "Not added. Returns come back to the warehouse.",
    users: people.length === 0 ? "No user invited yet" : people.join(", "),
    nobody: people.length === 0,
    salesChannel: channels.some((s) => s.status === "active")
      ? "Connected"
      : channels.some((s) => s.status !== "archived")
        ? "Added, not connected"
        : "None. Manual and CSV orders only.",
  };
}

/** How many paused clients the Overview notice names; it asks for one more, to know. */
export const PAUSED_NAMED = 3;

/** The Overview notice for these paused clients, or null for none (spec 0015 AC-8). */
export function pausedNotice(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  const named = names.slice(0, PAUSED_NAMED);
  const parts = names.length > PAUSED_NAMED ? [...named, "more"] : named;
  const last = parts.at(-1)!;
  const who = parts.length === 1 ? last : `${parts.slice(0, -1).join(", ")} and ${last}`;
  const one = names.length === 1;
  return `${who} ${one ? "is" : "are"} paused. Orders keep arriving, but nothing ships until the warehouse team resumes the ${one ? "account" : "accounts"}.`;
}

/** The return address fields of the form, in the order they show. */
const ADDRESS_FIELDS = [
  "name",
  "company",
  "address1",
  "address2",
  "city",
  "region",
  "postalCode",
  "phone",
] as const;
export type AddressField = (typeof ADDRESS_FIELDS)[number];

/** What the edit form holds: text as typed. */
export interface ClientEditDraft {
  name: string;
  shippingOnly: boolean;
  address: Record<AddressField, string>;
}

export const EMPTY_ADDRESS: Record<AddressField, string> = {
  name: "",
  company: "",
  address1: "",
  address2: "",
  city: "",
  region: "",
  postalCode: "",
  phone: "",
};

/** The form filled with a stored client. */
export function editDraftOf(c: ClientDetail): ClientEditDraft {
  const address = { ...EMPTY_ADDRESS };
  for (const field of ADDRESS_FIELDS) address[field] = c.returnAddress?.[field] ?? "";
  return { name: c.name, shippingOnly: c.shippingOnly, address };
}

export const addressIsEmpty = (address: ClientEditDraft["address"]): boolean =>
  ADDRESS_FIELDS.every((field) => address[field].trim() === "");

/** The stored address as lines to read, the way it goes on a label. */
export function addressLines(a: ReturnAddress | NonNullable<ClientDetail["returnAddress"]>) {
  return [
    a.name,
    a.company,
    a.address1,
    a.address2,
    `${a.city}, ${a.region} ${a.postalCode}`,
    a.phone,
  ].filter((line): line is string => Boolean(line));
}

/** The edit form's fields that can carry an error; `form` is for the whole form. */
export type ClientEditField = "name" | "shippingOnly" | `returnAddress.${AddressField}`;
export type ClientEditErrors = Partial<Record<ClientEditField | "form", string>>;

const upTo = (max: number) => `Use up to ${max} characters on one line.`;
const from1To = (max: number) => `Enter 1 to ${max} characters on one line.`;
export const EDIT_ERRORS: Record<ClientEditField, string> = {
  name: NAME_ERROR,
  shippingOnly: "Choose on or off.",
  "returnAddress.name": from1To(RETURN_ADDRESS_MAX.name),
  "returnAddress.company": upTo(RETURN_ADDRESS_MAX.company),
  "returnAddress.address1": from1To(RETURN_ADDRESS_MAX.address1),
  "returnAddress.address2": upTo(RETURN_ADDRESS_MAX.address2),
  "returnAddress.city": from1To(RETURN_ADDRESS_MAX.city),
  "returnAddress.region": "Choose a region.",
  "returnAddress.postalCode": "Use 5 digits, or 5 and 4 with a hyphen (78701-1234).",
  "returnAddress.phone": "Use 7 to 20 digits, spaces or + ( ) - .",
};

/** Issue paths as errors under the fields they name. */
function editErrorsAt(paths: readonly string[]): ClientEditErrors {
  const out: ClientEditErrors = {};
  for (const path of paths) {
    if (Object.hasOwn(EDIT_ERRORS, path)) {
      const field = path as ClientEditField;
      out[field] = EDIT_ERRORS[field];
    }
  }
  return out;
}

/**
 * What to say of a save that failed, away from its form: whether it was refused, or may
 * still have been saved, and then why. `done` names a command's own action.
 */
export function saveFailure(
  error: unknown,
  what: "client" | "store" = "client",
  done: "saved" | "paused" | "resumed" | "archived" | "restored" = "saved",
): string {
  if (endedAfterUnclear(error)) return messageOf(error);
  const says = isUnsure(error)
    ? `The ${what} may not be ${done}.`
    : `${what === "client" ? "Client" : "Store"} not ${done}.`;
  return `${says} ${messageOf(error)}`;
}

/** The address someone else saved while the form was open; undefined for any other error. */
export function changedAddress(error: unknown): ClientDetail["returnAddress"] | undefined {
  if (!(error instanceof ApiFailure) || error.code !== "CLIENT_ADDRESS_CHANGED") return undefined;
  const parsed = clientAddressChangedSchema.safeParse(error.details);
  return parsed.success ? parsed.data.returnAddress : undefined;
}

/** What an edit can change, as the body names it. */
export type ClientEditKey = "name" | "shippingOnly" | "returnAddress";
const NONE: ReadonlySet<ClientEditKey> = new Set();

/**
 * True when a failed write may still have been saved: no answer, a lost connection, a
 * server error or an answer that cannot be read. Only a clear refusal says it was not.
 */
export const isUnsure = (error: unknown): boolean =>
  !(error instanceof ApiFailure) || error.status >= 500;

/**
 * The body of an edit: only what differs from the client as it was when the form opened,
 * checked with the API's own rule. `unsure` names what an earlier save sent without a clear
 * answer: the server may hold that value, so it is sent again even when the person put the
 * old one back. An address with every field empty clears it, and it travels with the one the
 * form started from: the server refuses it when someone else changed that. Empty when
 * nothing differs.
 */
export function readClientEdit(
  opened: ClientDetail,
  draft: ClientEditDraft,
  unsure: ReadonlySet<ClientEditKey> = NONE,
) {
  const was = editDraftOf(opened);
  const sameAddress = ADDRESS_FIELDS.every((f) => draft.address[f].trim() === was.address[f]);
  const body = {
    ...(draft.name.trim() === was.name && !unsure.has("name") ? {} : { name: draft.name }),
    ...(draft.shippingOnly === was.shippingOnly && !unsure.has("shippingOnly")
      ? {}
      : { shippingOnly: draft.shippingOnly }),
    ...(sameAddress && !unsure.has("returnAddress")
      ? {}
      : {
          returnAddress: addressIsEmpty(draft.address) ? null : { ...draft.address },
          previousReturnAddress: opened.returnAddress,
        }),
  };
  if (Object.keys(body).length === 0) return { ok: true as const, body: {} };
  const parsed = clientEditInputSchema.safeParse(body);
  return parsed.success
    ? { ok: true as const, body: parsed.data }
    : {
        ok: false as const,
        errors: editErrorsAt(parsed.error.issues.map((i) => i.path.join("."))),
      };
}

/**
 * A refused edit under the field it names: `422` by its issue paths, open orders (AC-3) and
 * stock on hand (spec 0017 AC-19) under Shipping only. Anything else shows on the form.
 */
export function clientEditErrors(error: unknown): ClientEditErrors {
  if (error instanceof ApiFailure) {
    if (error.code === "CLIENT_HAS_OPEN_ORDERS" || error.code === "CLIENT_HAS_STOCK") {
      return { shippingOnly: error.message };
    }
    if (error.code === "VALIDATION_FAILED") {
      const errors = editErrorsAt(issuePaths(error));
      if (Object.keys(errors).length > 0) return errors;
    }
  }
  return { form: isUnsure(error) ? saveFailure(error) : messageOf(error) };
}
