"use client";

import { BarcodeIcon } from "@phosphor-icons/react";
import { type ReactNode, useEffect, useId, useRef } from "react";
import { cn } from "@/lib/utils";

/**
 * The scan field (spec 0008): 48 px, takes focus on mount and keeps it, calls
 * `onScan` on Enter with the trimmed value, ignores empty input, clears itself, and
 * announces the last result politely. It does not dedupe; the server's `scan_id` does.
 *
 * "Keeps it": a click on empty space (focus going nowhere) puts focus back; tabbing
 * to a real control is allowed, so the keyboard still works.
 */
const CONTROLS = new Set(["INPUT", "SELECT", "TEXTAREA", "BUTTON"]);

/**
 * Focus that went "nowhere": the page itself, or a container that only takes focus
 * from code or a click (the shell's `<main tabIndex={-1}>`, the skip link's target).
 */
function isPassive(el: Element | null): boolean {
  if (!el || el === document.body) return true;
  if (!(el instanceof HTMLElement) || el.tabIndex >= 0) return false;
  const control =
    CONTROLS.has(el.tagName) ||
    el.isContentEditable ||
    (el instanceof HTMLAnchorElement && !!el.href);
  return !control;
}

function ScanInput({
  label,
  onScan,
  result,
  className,
}: {
  label: string;
  onScan: (value: string) => void;
  /** The last result, announced politely ("Added 1 × SKU-1", say). */
  result?: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const id = useId();
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <div data-slot="scan-input" className={cn("grid gap-2", className)}>
      <label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </label>
      <div className="relative">
        <BarcodeIcon
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-4 size-6 -translate-y-1/2 text-subtle"
        />
        <input
          ref={ref}
          id={id}
          data-slot="scan-input-control"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          enterKeyHint="go"
          aria-describedby={`${id}-result`}
          className="h-(--scan-h) w-full rounded-control border border-input bg-card pr-4 pl-12 text-base text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
          onBlur={(e) => {
            if (e.relatedTarget === null || isPassive(e.relatedTarget)) {
              const el = e.currentTarget;
              requestAnimationFrame(() => {
                if (isPassive(document.activeElement)) el.focus();
              });
            }
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            const value = e.currentTarget.value.trim();
            e.currentTarget.value = "";
            if (value) onScan(value);
          }}
        />
      </div>
      <p id={`${id}-result`} aria-live="polite" className="min-h-5 text-sm text-muted-foreground">
        {result}
      </p>
    </div>
  );
}

export { ScanInput };
