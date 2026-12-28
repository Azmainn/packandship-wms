"use client";

import {
  storeConnectionSchema,
  storeKeysResultSchema,
  type StoreKeysInput,
  storeMappingSchema,
  storeMappingsSchema,
} from "@pns/shared/channels";
import { clientStoreSchema } from "@pns/shared/clients";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { api, keepsLoaded } from "./api";
import { clientKeys } from "./clients";
import { skuKeys } from "./skus";
import {
  channelKeys,
  connectionUrl,
  mappingsUrl,
  type MappingState,
  mappingUrl,
} from "./store-connection";

/** How often a reading in progress is looked at. */
const READING_POLL_MS = 3_000;

/** A store's connection as an admin may see it (spec 0022 AC-8). Never a key. */
export const useStoreConnection = (clientId: string, storeId: string) =>
  useQuery({
    queryKey: channelKeys.connection(storeId),
    queryFn: () => api(connectionUrl(clientId, storeId), { schema: storeConnectionSchema }),
  });

/** The writes to a store's connection and matches. None is repeated by itself. */
export function useStoreChannel(clientId: string, storeId: string) {
  const queryClient = useQueryClient();
  const reloadStore = () => {
    void queryClient.invalidateQueries({ queryKey: clientKeys.detail(clientId) });
    void queryClient.invalidateQueries({ queryKey: channelKeys.connection(storeId) });
  };
  const reloadMappings = () =>
    queryClient.invalidateQueries({ queryKey: channelKeys.mappings(storeId) });
  return {
    /** Answers with the page on which the shop's owner approves the access. */
    saveKeys: async (body: StoreKeysInput) => {
      const { authorizeUrl } = await api(connectionUrl(clientId, storeId), {
        method: "PUT",
        body,
        schema: storeKeysResultSchema,
      }).catch((error: unknown) => {
        reloadStore();
        throw error;
      });
      return authorizeUrl;
    },
    disconnect: () =>
      api(connectionUrl(clientId, storeId), {
        method: "DELETE",
        schema: clientStoreSchema,
      }).finally(reloadStore),
    refreshProducts: () =>
      api(mappingUrl(clientId, storeId, "refresh"), {
        method: "POST",
        body: {},
        schema: z.object({}),
      }).finally(() => void reloadMappings()),
    /** A product, or null to take the match off. */
    match: async (mappingId: string, skuId: string | null) => {
      try {
        return await api(mappingUrl(clientId, storeId, mappingId), {
          method: "PUT",
          body: { skuId },
          schema: storeMappingSchema,
        });
      } finally {
        // The product may have got the store's picture.
        void queryClient.invalidateQueries({ queryKey: skuKeys.lists });
        await reloadMappings();
      }
    },
  };
}

/** The store's variants, page after page under each other. Looks again while they are read. */
export function useStoreMappings(clientId: string, storeId: string, state: MappingState) {
  const q = useInfiniteQuery({
    queryKey: channelKeys.mappingList(storeId, state),
    queryFn: ({ pageParam }) =>
      api(mappingsUrl(clientId, storeId, state, pageParam), { schema: storeMappingsSchema }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    refetchInterval: (query) =>
      query.state.data?.pages[0]?.lastRead?.status === "running" ? READING_POLL_MS : false,
  });
  const pages = keepsLoaded(q) ? q.data?.pages : undefined;
  return {
    items: pages?.flatMap((page) => page.items),
    lastRead: pages?.[0]?.lastRead ?? null,
    error: q.error,
    hasMore: q.hasNextPage,
    loadingMore: q.isFetchingNextPage,
    showMore: () => void q.fetchNextPage(),
    retry: () => void q.refetch(),
  };
}
