import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** Text input (shadcn/ui source, restyled). Always used inside a Field with a visible label. */
function Input({ className, type, ...props }: ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "h-(--control-h) w-full min-w-0 rounded-control border border-input bg-card px-3 text-sm text-foreground pointer-coarse:text-base transition-colors placeholder:text-subtle",
        "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
        "disabled:cursor-not-allowed disabled:opacity-50",
        "aria-invalid:border-destructive-text",
        className,
      )}
      {...props}
    />
  );
}

export { Input };
