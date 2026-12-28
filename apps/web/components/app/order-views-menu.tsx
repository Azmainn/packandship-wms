"use client";

import { SAVED_VIEW_NAME_MAX } from "@pns/shared/order-queue";
import { BookmarkSimpleIcon, CheckIcon, DotsThreeIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { useClientPick } from "@/components/shell/use-client-pick";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FormError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { api, ApiFailure } from "@/lib/api";
import {
  currentView,
  openView,
  ORDER_VIEWS_KEY,
  pickOf,
  type QueueState,
  readViewName,
  type SavedView,
  savedViewListSchema,
  type SavedViewParams,
  savedViewResultSchema,
  SAVED_VIEWS_MAX,
  VIEW_CLIENT_GONE,
  viewFailure,
  viewParamsOf,
} from "@/lib/order-queue";
import { useMounted } from "@/lib/use-mounted";
import { useOpenForm } from "@/lib/use-open-form";
import { ConfirmDialog } from "./confirm-dialog";

const VIEWS_PATH = "/api/v1/orders/views";

/**
 * The writes of the caller's views. Each reads the list again, also after a refusal or no clear
 * answer, so that it shows what is stored. Nothing is ever sent again by itself.
 */
function useViewWrites() {
  const queryClient = useQueryClient();
  const reads =
    <A extends unknown[]>(send: (...args: A) => Promise<unknown>) =>
    async (...args: A) => {
      try {
        await send(...args);
      } finally {
        void queryClient.invalidateQueries({ queryKey: ORDER_VIEWS_KEY });
      }
    };
  return {
    create: reads((body: { name: string; params: SavedViewParams }) =>
      api(VIEWS_PATH, { body, schema: savedViewResultSchema }),
    ),
    change: reads((id: string, body: { name?: string; params?: SavedViewParams }) =>
      api(`${VIEWS_PATH}/${id}`, { method: "PATCH", body, schema: savedViewResultSchema }),
    ),
    // Answers with no body, which reads as null.
    remove: reads((id: string) =>
      api(`${VIEWS_PATH}/${id}/delete`, { method: "POST", schema: z.null() }),
    ),
  };
}

type OpenDialog = { kind: "save" } | { kind: "rename" | "delete"; view: SavedView };

/**
 * The caller's saved views (spec 0020 AC-19). Choosing one sets the sidebar's client, takes the
 * search words away and opens the view's URL. The button carries the name of the view that is
 * exactly what the page shows.
 */
export function OrderViewsMenu({
  state,
  clientId,
  clients,
  onOpen,
}: {
  state: QueueState;
  /** The client in effect. */
  clientId: string | null;
  /** Undefined until they are known: before that no view can be told from another's client. */
  clients: readonly { id: string }[] | undefined;
  /** Takes the search words away. */
  onOpen: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [, setPick] = useClientPick();
  const writes = useViewWrites();
  const views = useQuery({
    queryKey: ORDER_VIEWS_KEY,
    queryFn: () => api(VIEWS_PATH, { schema: savedViewListSchema }),
  });
  const items = views.data?.items ?? [];
  const known = clients ?? [];
  const pick = pickOf(known, clientId);
  const current = clients ? currentView(items, state, pick, known) : undefined;
  const params = viewParamsOf(state, pick);
  const full = items.length >= SAVED_VIEWS_MAX;

  function choose(view: SavedView) {
    const opened = openView(view.params, known);
    setOpen(false);
    onOpen();
    if (opened.href !== `${window.location.pathname}${window.location.search}`) {
      window.history.pushState(null, "", opened.href);
    }
    setPick(opened.clientId);
    if (opened.gone) toast.info(VIEW_CLIENT_GONE);
  }
  function ask(next: OpenDialog) {
    setOpen(false);
    setDialog(next);
  }
  async function update(view: SavedView) {
    try {
      await writes.change(view.id, { params });
      toast.success("View updated");
    } catch (error) {
      toast.error(viewFailure(error, "saved"));
    }
  }

  return (
    <div className="flex md:ml-auto">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button ref={button} disabled={clients === undefined}>
            <BookmarkSimpleIcon aria-hidden />
            {current ? (
              <>
                <span className="sr-only">Views, </span>
                <span className="max-w-40 truncate">{current.name}</span>
              </>
            ) : (
              "Views"
            )}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" aria-label="Views" className="grid gap-1 p-2">
          {views.isPending ? (
            <p className="px-2 py-1 text-sm text-muted-foreground">Loading…</p>
          ) : views.isError && !views.data ? (
            <div role="alert" className="grid justify-items-start gap-2 px-2 py-1 text-sm">
              Your views could not be loaded.
              <Button size="sm" onClick={() => void views.refetch()}>
                Retry
              </Button>
            </div>
          ) : items.length === 0 ? (
            <p className="px-2 py-1 text-sm text-muted-foreground">
              No views yet. Save the filters you use every day.
            </p>
          ) : (
            <ul aria-label="Your views" className="grid max-h-80 overflow-y-auto">
              {items.map((view) => (
                <li key={view.id} className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-current={view === current || undefined}
                    onClick={() => choose(view)}
                    className="flex min-h-(--option-h) min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-row px-2 text-left text-sm hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                  >
                    <span className="flex-1 truncate">{view.name}</span>
                    {view === current ? (
                      <CheckIcon aria-hidden className="size-4 shrink-0" />
                    ) : null}
                  </button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button size="icon" variant="ghost" aria-label={`Actions for ${view.name}`}>
                        <DotsThreeIcon aria-hidden />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => ask({ kind: "rename", view })}>
                        Rename
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={view === current}
                        onSelect={() => void update(view)}
                      >
                        Update to current filters
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        variant="danger"
                        onSelect={() => ask({ kind: "delete", view })}
                      >
                        Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </li>
              ))}
            </ul>
          )}
          <div className="grid gap-1 border-t border-border pt-2">
            <Button disabled={full} onClick={() => ask({ kind: "save" })}>
              Save current view
            </Button>
            {full ? (
              <p className="px-2 text-xs text-muted-foreground">
                You have {SAVED_VIEWS_MAX} views. Delete one first to save another.
              </p>
            ) : null}
          </div>
        </PopoverContent>
      </Popover>
      {dialog ? (
        <ViewDialog
          key={dialog.kind}
          dialog={dialog}
          params={params}
          writes={writes}
          onClose={() => setDialog(null)}
          opener={button}
        />
      ) : null}
    </div>
  );
}

function ViewDialog({
  dialog,
  params,
  writes,
  onClose,
  opener,
}: {
  dialog: OpenDialog;
  params: SavedViewParams;
  writes: ReturnType<typeof useViewWrites>;
  onClose: () => void;
  opener: { readonly current: HTMLElement | null };
}) {
  // Radix gives focus back to a dialog's own trigger only, and these have none.
  useEffect(
    () => () => {
      setTimeout(() => opener.current?.focus());
    },
    [opener],
  );
  if (dialog.kind === "save") {
    return (
      <ViewNameDialog
        title="Save current view"
        description="Keeps this tab, its filters and the client. The words of a search are never kept."
        actionLabel="Save view"
        done="View saved"
        send={(name) => writes.create({ name, params })}
        onClose={onClose}
      />
    );
  }
  const { view } = dialog;
  return dialog.kind === "rename" ? (
    <ViewNameDialog
      title="Rename view"
      description="Only the name changes."
      actionLabel="Save name"
      done="View renamed"
      startName={view.name}
      send={(name) => writes.change(view.id, { name })}
      onClose={onClose}
    />
  ) : (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={<span className="wrap-anywhere">{`Delete ${view.name}?`}</span>}
      description="Only this saved view goes. No order changes."
      actionLabel="Delete view"
      variant="danger"
      onConfirm={async () => {
        try {
          await writes.remove(view.id);
        } catch (error) {
          throw new ApiFailure(0, "VIEW", viewFailure(error, "deleted"));
        }
        toast.success("View deleted");
      }}
    />
  );
}

/** Asks for a view's name. After an unclear save it stays open and says so; only a person sends again. */
function ViewNameDialog({
  title,
  description,
  actionLabel,
  done,
  startName = "",
  send,
  onClose,
}: {
  title: string;
  description: string;
  actionLabel: string;
  done: string;
  startName?: string;
  send: (name: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [name, setName] = useState(startName);
  const [error, setError] = useState<{ at: "name" | "form"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const mounted = useMounted();
  useOpenForm();

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const read = readViewName(name);
    if (!read.ok) {
      setError({ at: "name", text: read.error });
      field.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await send(read.name);
    } catch (failed) {
      const text = viewFailure(failed, "saved");
      // The page is gone (Back, a link): say it where the person is now.
      if (!mounted.current) toast.error(text);
      setBusy(false);
      const taken = failed instanceof ApiFailure && failed.code === "VIEW_NAME_TAKEN";
      setError({ at: taken ? "name" : "form", text });
      return;
    }
    toast.success(done);
    if (mounted.current) onClose();
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent>
        <form method="post" noValidate onSubmit={(e) => void onSubmit(e)} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <Field label="Name" error={error?.at === "name" ? error.text : undefined}>
            {(control) => (
              <Input
                {...control}
                ref={field}
                name="name"
                autoComplete="off"
                maxLength={SAVED_VIEW_NAME_MAX}
                readOnly={busy}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setError(null);
                }}
              />
            )}
          </Field>
          <FormError>{error?.at === "form" ? error.text : null}</FormError>
          <DialogFooter>
            <DialogClose asChild>
              <Button disabled={busy}>Cancel</Button>
            </DialogClose>
            <Button variant="primary" type="submit" loading={busy}>
              {actionLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
