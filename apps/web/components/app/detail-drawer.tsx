"use client";

import { Dialog as DialogPrimitive } from "radix-ui";
import { type ReactNode, useRef } from "react";
import { DialogCloseButton, OVERLAY } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { EmptyState, ErrorState, StaleNote } from "./states";

export type DrawerState = "loading" | "ready" | "error" | "unavailable";

/**
 * The detail drawer (spec 0008, AC-8): floats at the right, 8 px in from the window
 * from 768 px up and filling the screen below that. Opens from the right, its open state lives in
 * the URL (pair it with `useDrawerParam`), Esc and the close button close it, focus
 * stays inside while open and returns to the row that opened it. `ready` with an `error`
 * is a refresh that failed: the record stays, under a note with Retry.
 */
function DetailDrawer({
  open,
  onClose,
  title,
  description,
  state,
  error,
  onRetry,
  wide = false,
  footer,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  state: DrawerState;
  error?: unknown;
  onRetry?: () => void;
  wide?: boolean;
  /** Actions pinned to the bottom (one main action at most). */
  footer?: ReactNode;
  children?: ReactNode;
}) {
  // Radix returns focus to a dialog trigger, and a drawer opened from a row or a link
  // has none, so the drawer remembers what had focus when it opened and returns there.
  const opener = useRef<HTMLElement | null>(null);
  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className={OVERLAY} />
        <DialogPrimitive.Content
          data-slot="detail-drawer"
          aria-busy={state === "loading" || undefined}
          className={cn(
            "fixed inset-y-0 right-0 z-50 flex w-full flex-col bg-card text-card-foreground md:inset-y-2 md:right-2 md:overflow-hidden md:rounded-frame md:shadow-raised motion-safe:animate-drawer-in",
            // Full width below 768 px; 480 (or 640) px from there up.
            wide ? "md:max-w-(--drawer-wide-width)" : "md:max-w-(--drawer-width)",
          )}
          {...(description ? {} : { "aria-describedby": undefined })}
          onOpenAutoFocus={() => {
            const active = document.activeElement;
            opener.current =
              active instanceof HTMLElement && active !== document.body ? active : null;
          }}
          onCloseAutoFocus={(e) => {
            const el = opener.current;
            opener.current = null;
            if (el?.isConnected) {
              e.preventDefault();
              el.focus();
            }
          }}
        >
          <header className="flex min-h-13 items-center gap-3 border-b border-border py-2 pr-4 pl-6">
            <div className="grid min-w-0 flex-1">
              <DialogPrimitive.Title className="truncate text-base font-semibold">
                {title}
              </DialogPrimitive.Title>
              {description ? (
                <DialogPrimitive.Description className="text-sm text-muted-foreground">
                  {description}
                </DialogPrimitive.Description>
              ) : null}
            </div>
            <DialogCloseButton />
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
            {state === "loading" ? (
              <div role="status" aria-label="Loading" className="grid gap-3">
                <Skeleton className="h-5 w-1/2" />
                <Skeleton className="h-4 w-3/4" />
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-24 w-full" />
              </div>
            ) : state === "error" ? (
              <ErrorState error={error} {...(onRetry ? { onRetry } : {})} />
            ) : state === "unavailable" ? (
              <EmptyState
                title="Not available"
                description="This item may have been removed, or you may not have access to it."
              />
            ) : (
              <div className="grid gap-6">
                {error ? <StaleNote what="record" onRetry={onRetry} /> : null}
                {children}
              </div>
            )}
          </div>
          {footer && state === "ready" ? (
            <footer className="flex justify-end gap-2 border-t border-border px-6 py-4">
              {footer}
            </footer>
          ) : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export { DetailDrawer };
