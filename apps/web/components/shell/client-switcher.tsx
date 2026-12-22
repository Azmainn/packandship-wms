"use client";

import { CaretUpDownIcon, CheckIcon, StackIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { ME_CONTEXT_MAX_CLIENTS } from "@pns/shared/dist/me-context";
import { api } from "@/lib/api";
import { ME_CONTEXT_KEY, meContextSchema, switcherState, switcherView } from "@/lib/context";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useClientPick } from "./use-client-pick";

/** The client tile: the first letter, or the stack icon for "All clients". */
function Tile({ letter }: { letter: string | null }) {
  return (
    <span
      aria-hidden
      className="inline-flex size-8 shrink-0 items-center justify-center rounded-control bg-card text-sm font-semibold text-foreground shadow-raised"
    >
      {letter ?? <StackIcon className="size-4" />}
    </span>
  );
}

/**
 * The client switcher under the brand (spec 0008 AC-18, AC-23). The pick is only a
 * filter, remembered on this device; the server never reads it. In the rail only the
 * tile shows, with the label in a tooltip and the menu beside the rail.
 */
export function ClientSwitcher({ rail }: { rail: boolean }) {
  const q = useQuery({
    queryKey: ME_CONTEXT_KEY,
    queryFn: () => api("/api/v1/me/context", { schema: meContextSchema }),
  });
  const [stored, setPick] = useClientPick();
  const state = switcherState(q, stored);
  const view = switcherView(state);

  const face = (
    <>
      <Tile letter={view.tile} />
      {rail ? (
        <span className="sr-only">{view.label}</span>
      ) : (
        <span className="grid min-w-0 flex-1 text-left">
          <span className="truncate text-sm font-medium">{view.label}</span>
          {view.warehouse ? (
            <span className="truncate text-xs text-muted-foreground group-hover:text-sidebar-foreground">
              {view.warehouse}
            </span>
          ) : null}
        </span>
      )}
    </>
  );
  const boxClass = cn(
    "flex min-h-(--control-h) w-full items-center gap-2 rounded-control text-sidebar-foreground",
    rail ? "justify-center" : "px-2 py-1",
  );

  if (state.kind === "failed") {
    return (
      <div className={cn("grid gap-1", rail && "justify-items-center")} data-slot="client-switcher">
        <div className={boxClass}>{face}</div>
        <Button size="sm" variant="ghost" onClick={() => void q.refetch()}>
          Retry
        </Button>
      </div>
    );
  }

  const withTip = (node: React.ReactElement) =>
    rail ? (
      <Tooltip>
        <TooltipTrigger asChild>{node}</TooltipTrigger>
        <TooltipContent side="right">{view.label}</TooltipContent>
      </Tooltip>
    ) : (
      node
    );

  if (!view.menu || state.kind !== "ready") {
    return withTip(
      <div
        className={boxClass}
        data-slot="client-switcher"
        {...(rail ? { tabIndex: 0, role: "group", "aria-label": `Client: ${view.label}` } : {})}
      >
        {face}
      </div>,
    );
  }

  const { selectedId, context } = state;
  return (
    <DropdownMenu>
      {withTip(
        <DropdownMenuTrigger
          data-slot="client-switcher"
          className={cn(
            boxClass,
            "group cursor-pointer hover:bg-sidebar-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
          )}
          aria-label={rail ? `Client: ${view.label}` : undefined}
        >
          {face}
          {rail ? null : <CaretUpDownIcon aria-hidden className="size-4 text-muted-foreground" />}
        </DropdownMenuTrigger>,
      )}
      <DropdownMenuContent side={rail ? "right" : "bottom"} align="start" className="w-60">
        <DropdownMenuLabel>Client</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => setPick(null)}>
          <StackIcon aria-hidden />
          <span className="flex-1">All clients</span>
          {selectedId === null ? <CheckIcon aria-label="Selected" /> : null}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {context.clients.map((c) => (
          <DropdownMenuItem key={c.id} onSelect={() => setPick(c.id)}>
            <span className="flex-1 truncate">{c.name}</span>
            {selectedId === c.id ? <CheckIcon aria-label="Selected" /> : null}
          </DropdownMenuItem>
        ))}
        {context.clientsTruncated ? (
          <p className="px-2 py-1 text-xs text-muted-foreground">
            Showing the first {ME_CONTEXT_MAX_CLIENTS} clients.
          </p>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
