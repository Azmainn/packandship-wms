"use client";

import { CaretLeftIcon, CaretRightIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type PagerProps = {
  hasPrevious: boolean;
  hasNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
};

/**
 * Previous and Next over the cursor (spec 0008, AC-7): no page numbers, no totals.
 * An unavailable button is `aria-disabled`, not `disabled`, so it keeps focus: both
 * go unavailable while a page loads, and a real `disabled` would drop the keyboard
 * user's focus to the page after every Next.
 */
function Pager({
  hasPrevious,
  hasNext,
  onPrevious,
  onNext,
  className,
}: PagerProps & { className?: string }) {
  return (
    <nav
      aria-label="Pages"
      data-slot="pager"
      className={cn("flex items-center justify-end gap-2 px-4", className)}
    >
      <Button
        size="sm"
        aria-disabled={!hasPrevious || undefined}
        onClick={() => {
          if (hasPrevious) onPrevious();
        }}
      >
        <CaretLeftIcon aria-hidden />
        Previous
      </Button>
      <Button
        size="sm"
        aria-disabled={!hasNext || undefined}
        onClick={() => {
          if (hasNext) onNext();
        }}
      >
        Next
        <CaretRightIcon aria-hidden />
      </Button>
    </nav>
  );
}

export { Pager };
