import { meContextSchema, type MeContext } from "@pns/shared/dist/me-context";

/**
 * What the caller may pick from (spec 0008, `GET /api/v1/me/context`; one Zod schema
 * shared with the API). The selected client is only a filter: the server never reads
 * `pns_client`, and an id is accepted only when it is in the caller's own list
 * (AC-18, AC-19).
 */
export { meContextSchema, type MeContext };
export const ME_CONTEXT_KEY = ["me-context"] as const;

/** The cookie that remembers the pick on this device. One id; not a credential. */
export const CLIENT_COOKIE = "pns_client";

/** The stored id, only when it is still in the caller's list; else no selection. */
export function selectedClientId(
  clients: readonly { id: string }[],
  stored: string | null | undefined,
): string | null {
  return stored && clients.some((c) => c.id === stored) ? stored : null;
}

export type SwitcherState =
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "ready"; context: MeContext; selectedId: string | null };

/** The switcher's state from its query. A list that loaded stays when a refresh fails. */
export function switcherState(
  q: { data: MeContext | undefined; isError: boolean },
  stored: string | null,
): SwitcherState {
  if (q.data)
    return {
      kind: "ready",
      context: q.data,
      selectedId: selectedClientId(q.data.clients, stored),
    };
  return { kind: q.isError ? "failed" : "loading" };
}

export interface SwitcherView {
  label: string;
  /** The tile: the client's first letter, or null for the stack icon ("All clients"). */
  tile: string | null;
  /** True when there is a choice to make (two or more clients). */
  menu: boolean;
  /** The warehouse line, only when there is exactly one warehouse. */
  warehouse: string | null;
}

/** The switcher's label rules (spec 0008, value sourcing table). */
export function switcherView(state: SwitcherState): SwitcherView {
  if (state.kind === "loading")
    return { label: "Loading…", tile: null, menu: false, warehouse: null };
  if (state.kind === "failed")
    return { label: "Clients unavailable", tile: null, menu: false, warehouse: null };
  const { clients, warehouses } = state.context;
  const warehouse = warehouses.length === 1 ? warehouses[0]!.name : null;
  if (clients.length === 0) return { label: "No clients yet", tile: null, menu: false, warehouse };
  const lone = clients.length === 1 ? clients[0]! : null;
  const picked = lone ?? clients.find((c) => c.id === state.selectedId) ?? null;
  return {
    label: picked ? picked.name : "All clients",
    tile: picked ? picked.name.trim().charAt(0).toUpperCase() || null : null,
    menu: clients.length >= 2,
    warehouse,
  };
}

/** Reads one cookie in the browser. */
export function readCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  for (const part of document.cookie.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k !== name) continue;
    try {
      return decodeURIComponent(v.join("="));
    } catch {
      return null; // a malformed value is no selection, never an error page
    }
  }
  return null;
}

/**
 * Writes (or with null, deletes) a device preference cookie: `Path=/`, `SameSite=Lax`,
 * one year, and `Secure` on https (spec 0008 data model). Not a credential.
 */
export function writeCookie(name: string, value: string | null) {
  const secure = location.protocol === "https:" ? "; secure" : "";
  document.cookie =
    value === null
      ? `${name}=; path=/; max-age=0; samesite=lax${secure}`
      : `${name}=${encodeURIComponent(value)}; path=/; max-age=31536000; samesite=lax${secure}`;
}

/** Writes (or with null, deletes) the client pick for this device. */
export function writeClientCookie(id: string | null) {
  writeCookie(CLIENT_COOKIE, id);
}
