import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/**
 * Tag (spec 0008; shadcn's Badge restyled): a pill with a faint grey fill, no border
 * and dark text, with an optional small icon. StatusPill adds one tone dot.
 */
function Tag({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      data-slot="tag"
      className={cn(
        "inline-flex h-6 w-fit max-w-full shrink-0 items-center gap-1 rounded-full bg-secondary px-2 text-xs font-medium whitespace-nowrap text-secondary-foreground [&_svg]:size-3 [&_svg]:shrink-0",
        className,
      )}
      {...props}
    />
  );
}

export { Tag };
