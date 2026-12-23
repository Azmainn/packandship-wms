"use client";

import { FunnelSimpleIcon } from "@phosphor-icons/react";
import { ToggleGroup as ToggleGroupPrimitive } from "radix-ui";
import { type ReactNode, useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  anyActive,
  type FilterDef,
  moreActiveCount,
  TIME_RANGES,
  type TimeRangeValue,
} from "@/lib/filters";
import { cn } from "@/lib/utils";

export type FilterBarItem = FilterDef & {
  /** The control, given the id its label points at. */
  render: (id: string) => ReactNode;
};

function FilterSlot({ item }: { item: FilterBarItem }) {
  const id = useId();
  return (
    <div className="grid min-w-40 gap-1" data-filter={item.id}>
      <Label htmlFor={id}>{item.label}</Label>
      {item.render(id)}
    </div>
  );
}

/**
 * The filter bar (spec 0008, AC-9): primary filters in the bar, the rest behind one
 * More filters button (never deeper), which shows how many of its filters are active.
 * Clear all resets everything; the page sets each filter back to its default.
 */
function FilterBar({
  filters,
  onClearAll,
  timeRange,
  timeRangeActive = false,
  label = "Filters",
  className,
}: {
  filters: readonly FilterBarItem[];
  onClearAll: () => void;
  /** An optional time range control at the start of the bar. */
  timeRange?: ReactNode;
  /** True when the range differs from the page's default, so Clear all is offered. */
  timeRangeActive?: boolean;
  /** Names the bar for screen readers, when a page has more than one. */
  label?: string;
  className?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const primary = filters.filter((f) => f.primary);
  const more = filters.filter((f) => !f.primary);
  const moreCount = moreActiveCount(filters);
  return (
    <div
      ref={root}
      data-slot="filter-bar"
      role="group"
      aria-label={label}
      className={cn("flex flex-wrap items-end gap-3", className)}
    >
      {timeRange}
      {primary.map((f) => (
        <FilterSlot key={f.id} item={f} />
      ))}
      {more.length > 0 ? (
        <Popover>
          <PopoverTrigger asChild>
            <Button>
              <FunnelSimpleIcon aria-hidden />
              More filters
              {moreCount > 0 ? (
                <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-selected px-1 text-xs text-selected-foreground">
                  <span className="sr-only">, </span>
                  {moreCount}
                  <span className="sr-only"> active</span>
                </span>
              ) : null}
            </Button>
          </PopoverTrigger>
          <PopoverContent aria-label="More filters" className="grid w-80 gap-4">
            {more.map((f) => (
              <FilterSlot key={f.id} item={f} />
            ))}
          </PopoverContent>
        </Popover>
      ) : null}
      {timeRangeActive || anyActive(filters) ? (
        <Button
          variant="ghost"
          onClick={() => {
            onClearAll();
            // The button goes away with nothing active; keep focus in the bar.
            requestAnimationFrame(() => {
              const buttons = [...(root.current?.querySelectorAll("button") ?? [])];
              const target =
                buttons.find((b) => b.getAttribute("aria-checked") === "true") ??
                buttons.find((b) => !b.disabled);
              target?.focus();
            });
          }}
        >
          Clear all
        </Button>
      ) : null}
    </div>
  );
}

/**
 * Today, Week, Month, Quarter, Lifetime (AC-9). It only reports the choice; what a
 * range means in dates and time zones is the page's business. One line: on a phone the
 * track scrolls sideways.
 */
function TimeRange({
  value,
  onChange,
  label = "Time range",
}: {
  value: TimeRangeValue;
  onChange: (value: TimeRangeValue) => void;
  label?: string;
}) {
  return (
    <ToggleGroupPrimitive.Root
      type="single"
      value={value}
      onValueChange={(v) => {
        if (v) onChange(v as TimeRangeValue);
      }}
      aria-label={label}
      data-slot="time-range"
      className="inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-full bg-secondary p-0.5"
    >
      {TIME_RANGES.map((r) => (
        <ToggleGroupPrimitive.Item
          key={r.value}
          value={r.value}
          className="inline-flex h-(--control-sm-h) shrink-0 cursor-pointer items-center rounded-full px-3 text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring data-[state=on]:bg-card data-[state=on]:font-medium data-[state=on]:shadow-control data-[state=on]:text-foreground"
        >
          {r.label}
        </ToggleGroupPrimitive.Item>
      ))}
    </ToggleGroupPrimitive.Root>
  );
}

export { FilterBar, TimeRange };
