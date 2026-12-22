"use client";

import { AlertDialog as AlertDialogPrimitive } from "radix-ui";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/field";
import { messageOf } from "@/lib/api";

/**
 * Confirms a change to money or a destructive change, never a toast (spec 0008,
 * AC-10). One sentence says what will happen, the button names the action ("Void
 * label"), and first focus is on Cancel. While `onConfirm` runs the action button
 * shows loading; a thrown error stays in the dialog and the button can be pressed
 * again.
 *
 * Retry contract (CLAUDE.md: commands that change money or stock take an idempotency
 * key): `onConfirm` gets one key per opening of the dialog, the same on every retry,
 * and must send it with the command (`idempotencyKey` of `api()`), so a retry after a
 * timeout never runs the change twice. The next opening gets a new key.
 */
function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  actionLabel,
  variant = "normal",
  onConfirm,
  trigger,
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  title: ReactNode;
  /** One sentence: what will happen. */
  description: ReactNode;
  /** Names the action, e.g. "Void label". Never "OK" or "Yes". */
  actionLabel: string;
  variant?: "normal" | "danger";
  onConfirm: (idempotencyKey: string) => void | Promise<void>;
  trigger?: ReactNode;
}) {
  const [inner, setInner] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // One key per opening. Kept in state, not a ref, so it can be reset during render.
  const [key, setKey] = useState<string | null>(null);
  const isOpen = open ?? inner;
  // However it closed (Cancel, Esc, success, or the parent setting `open` to false),
  // the next opening starts clean: no old error, and a new key.
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (wasOpen !== isOpen) {
    setWasOpen(isOpen);
    if (!isOpen) {
      setError(null);
      setKey(null);
    }
  }
  const setOpen = (next: boolean) => {
    if (busy) return;
    setInner(next);
    onOpenChange?.(next);
  };

  async function run() {
    const k = key ?? crypto.randomUUID();
    setKey(k);
    setBusy(true);
    setError(null);
    try {
      await onConfirm(k);
      setBusy(false);
      setInner(false);
      onOpenChange?.(false);
    } catch (e) {
      setBusy(false);
      setError(e);
    }
  }

  return (
    <AlertDialogPrimitive.Root open={isOpen} onOpenChange={setOpen}>
      {trigger ? (
        <AlertDialogPrimitive.Trigger asChild>{trigger}</AlertDialogPrimitive.Trigger>
      ) : null}
      <AlertDialogPrimitive.Portal>
        <AlertDialogPrimitive.Overlay className="fixed inset-0 z-50 bg-overlay" />
        <AlertDialogPrimitive.Content
          data-slot="confirm-dialog"
          data-variant={variant}
          className="fixed inset-x-4 top-1/2 z-50 mx-auto grid max-w-md -translate-y-1/2 gap-4 rounded-sheet border border-sheet-line bg-card p-6 text-card-foreground shadow-raised"
        >
          <div className="grid gap-2">
            <AlertDialogPrimitive.Title className="text-base font-semibold">
              {title}
            </AlertDialogPrimitive.Title>
            <AlertDialogPrimitive.Description className="text-sm text-muted-foreground">
              {description}
            </AlertDialogPrimitive.Description>
          </div>
          {error ? <FormError>{messageOf(error)}</FormError> : null}
          <div className="flex flex-col-reverse gap-2 md:flex-row md:justify-end">
            <AlertDialogPrimitive.Cancel asChild>
              <Button>Cancel</Button>
            </AlertDialogPrimitive.Cancel>
            <Button
              variant={variant === "danger" ? "danger" : "primary"}
              loading={busy}
              onClick={() => void run()}
            >
              {actionLabel}
            </Button>
          </div>
        </AlertDialogPrimitive.Content>
      </AlertDialogPrimitive.Portal>
    </AlertDialogPrimitive.Root>
  );
}

export { ConfirmDialog };
