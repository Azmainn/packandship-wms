import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** Skeleton (shadcn/ui source): a quiet grey block that pulses while data loads. */
function Skeleton({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      aria-hidden
      className={cn("animate-pulse rounded-control bg-secondary", className)}
      {...props}
    />
  );
}

export { Skeleton };
