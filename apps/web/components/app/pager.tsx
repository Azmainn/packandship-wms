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

/** Previous and Next over the cursor (spec 0008, AC-7): no page numbers, no totals. */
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
      className={cn("flex items-center justify-end gap-2", className)}
    >
      <Button size="sm" disabled={!hasPrevious} onClick={onPrevious}>
        <CaretLeftIcon aria-hidden />
        Previous
      </Button>
      <Button size="sm" disabled={!hasNext} onClick={onNext}>
        Next
        <CaretRightIcon aria-hidden />
      </Button>
    </nav>
  );
}

export { Pager };
