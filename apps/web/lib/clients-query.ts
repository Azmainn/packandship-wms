"use client";

import type {
  ClientCommand,
  ClientEditInput,
  StoreCommand,
  StoreCreateInput,
  StoreRenameInput,
} from "@pns/domain";
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiFailure } from "./api";
import {
  type ClientDetail,
  clientDetailSchema,
  type ClientEditKey,
  clientKeys,
  isUnsure,
} from "./clients";
import { ME_CONTEXT_KEY } from "./context";
import { drawerStateOf, recordIdParam } from "./drawer-param";

/**
 * The fields an edit sent without a clear answer, per client: the server may hold them. Kept
 * until this client is read again after that save, so closing the form does not forget them.
 */
const unsureKey = (id: string) => ["client-edit-unsure", id] as const;
interface UnsureEdit {
  fields: ReadonlySet<ClientEditKey>;
  /** `performance.now()` of the save's end; a read that left before it says nothing. */
  at: number;
}

async function readClient(queryClient: QueryClient, id: string) {
  const left = performance.now();
  const client = await api(`/api/v1/clients/${id}`, { schema: clientDetailSchema });
  const mark = queryClient.getQueryData<UnsureEdit>(unsureKey(client.id));
  if (mark && mark.at <= left) queryClient.removeQueries({ queryKey: unsureKey(client.id) });
  return client;
}

/**
 * One client for the drawer (AC-6, AC-9). A param that is not a UUID makes no call;
 * the drawer shows "not available" for it, exactly as for a `404`.
 */
export function useClientDetail(rawId: string | null) {
  const id = recordIdParam(rawId);
  const queryClient = useQueryClient();
  const q = useQuery({
    queryKey: clientKeys.detail(id ?? ""),
    queryFn: () => readClient(queryClient, id!),
    enabled: id !== null,
  });
  return { query: q, state: drawerStateOf(rawId, q) };
}

/**
 * The writes of one client (spec 0015). Each answers with the whole client, which fills the
 * drawer. Only this client's detail, the client lists and the sidebar's client switcher
 * (which lists clients by name) load again. A write is never repeated here.
 */
export function useClientWrites(id: string) {
  const queryClient = useQueryClient();
  const detail = clientKeys.detail(id);
  function reloadLists() {
    void queryClient.invalidateQueries({ queryKey: clientKeys.lists });
    void queryClient.invalidateQueries({ queryKey: ME_CONTEXT_KEY });
  }
  async function send(
    path: string,
    method: "POST" | "PATCH",
    body: object,
    markUnsure?: () => void,
  ) {
    try {
      const saved = await api(`/api/v1/clients/${id}${path}`, {
        method,
        body,
        schema: clientDetailSchema,
      });
      // A read that left before this write must not put the old client back.
      await Promise.all([
        queryClient.cancelQueries({ queryKey: detail }),
        queryClient.cancelQueries({ queryKey: clientKeys.lists }),
      ]);
      queryClient.setQueryData(detail, saved);
      queryClient.removeQueries({ queryKey: unsureKey(id) });
      reloadLists();
      return saved;
    } catch (error) {
      // Someone else changed it first, or this write may have landed: show what is true now.
      if (isUnsure(error)) markUnsure?.();
      if (isUnsure(error) || (error instanceof ApiFailure && error.status === 409)) {
        void queryClient.invalidateQueries({ queryKey: detail });
        reloadLists();
      }
      throw error;
    }
  }
  const unsureFields = (): ReadonlySet<ClientEditKey> =>
    queryClient.getQueryData<UnsureEdit>(unsureKey(id))?.fields ?? new Set();
  return {
    /** What an earlier edit may have saved, for a form that opens now. */
    unsureFields,
    edit: (body: ClientEditInput) =>
      send("", "PATCH", body, () => {
        const sent = (["name", "shippingOnly", "returnAddress"] as const).filter(
          (key) => body[key] !== undefined,
        );
        queryClient.setQueryData<UnsureEdit>(unsureKey(id), {
          fields: new Set([...unsureFields(), ...sent]),
          at: performance.now(),
        });
      }),
    command: (command: ClientCommand) => send(`/${command}`, "POST", {}),
    addStore: (body: StoreCreateInput) => send("/stores", "POST", body),
    /** Whether a shop is on this client, as last read. */
    showsShop: (shopDomain: string) =>
      queryClient
        .getQueryData<ClientDetail>(detail)
        ?.stores.some((s) => s.shopDomain === shopDomain) === true,
    /** The client as the server has it now. */
    readNow: () =>
      queryClient.fetchQuery({
        queryKey: detail,
        queryFn: () => readClient(queryClient, id),
        staleTime: 0,
      }),
    renameStore: (storeId: string, body: StoreRenameInput) =>
      send(`/stores/${storeId}`, "PATCH", body),
    storeCommand: (storeId: string, command: StoreCommand) =>
      send(`/stores/${storeId}/${command}`, "POST", {}),
  };
}
