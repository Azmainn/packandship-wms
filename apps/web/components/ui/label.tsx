"use client";

import { Label as LabelPrimitive } from "radix-ui";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** Field label (shadcn/ui source, restyled): small, grey, sentence case. */
function Label({ className, ...props }: ComponentProps<typeof LabelPrimitive.Root>) {
  return (
    <LabelPrimitive.Root
      data-slot="label"
      className={cn("text-xs text-muted-foreground select-none", className)}
      {...props}
    />
  );
}

export { Label };
