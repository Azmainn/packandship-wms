"use client";

import { InfoIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { clientKeys, clientListSchema, PAUSED_NAMED, pausedNotice } from "@/lib/clients";
import { Sheet } from "./sheet";

/**
 * Overview's notice that a client of the caller is paused (spec 0015 AC-8), for those who
 * read clients and do not manage them. Nothing while it loads, or when none is paused.
 */
export function PausedClientsNotice() {
  const { data } = useQuery({
    queryKey: clientKeys.pausedNotice,
    queryFn: () =>
      api(`/api/v1/clients?status=paused&limit=${PAUSED_NAMED + 1}`, { schema: clientListSchema }),
  });
  const text = pausedNotice((data?.items ?? []).map((client) => client.name));
  if (!text) return null;
  return (
    <Sheet role="status" data-testid="paused-notice" className="flex items-start gap-3 text-sm">
      <InfoIcon aria-hidden className="size-5 shrink-0 text-muted-foreground" />
      <p className="min-w-0 wrap-anywhere">{text}</p>
    </Sheet>
  );
}
