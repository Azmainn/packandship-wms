"use client";

import { CheckIcon, MinusIcon } from "@phosphor-icons/react";
import { Checkbox as CheckboxPrimitive } from "radix-ui";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/**
 * Checkbox (shadcn/ui source, restyled). The box is 16 px inside a 24 px target, so
 * the target meets WCAG 2.5.8. Checked fills with the accent (a selection colour);
 * `checked="indeterminate"` shows the mixed state.
 */
function Checkbox({ className, ...props }: ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        "group/checkbox inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-control focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <span
        aria-hidden
        className="flex size-4 items-center justify-center rounded-sheet border border-input bg-card text-primary-foreground transition-colors group-data-[state=checked]/checkbox:border-primary group-data-[state=checked]/checkbox:bg-primary group-data-[state=indeterminate]/checkbox:border-primary group-data-[state=indeterminate]/checkbox:bg-primary group-aria-invalid/checkbox:border-destructive-text"
      >
        <CheckboxPrimitive.Indicator className="flex items-center justify-center">
          <CheckIcon
            weight="bold"
            className="size-3 group-data-[state=indeterminate]/checkbox:hidden"
          />
          <MinusIcon
            weight="bold"
            className="hidden size-3 group-data-[state=indeterminate]/checkbox:block"
          />
        </CheckboxPrimitive.Indicator>
      </span>
    </CheckboxPrimitive.Root>
  );
}

export { Checkbox };
