"use client";

import { CaretUpDownIcon, CheckIcon } from "@phosphor-icons/react";
import { useState } from "react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export type ComboboxOption = { value: string; label: string };

/**
 * A searchable single choice (shadcn's Combobox pattern: Popover plus Command). The
 * trigger looks like a Select; give it a visible label through Field (`id` and
 * aria props are passed on to the trigger).
 */
function Combobox({
  options,
  value,
  onChange,
  placeholder = "Choose…",
  searchLabel = "Search",
  emptyText = "No match.",
  disabled,
  className,
  ...aria
}: {
  options: readonly ComboboxOption[];
  value: string | null;
  onChange: (value: string | null) => void;
  placeholder?: string;
  searchLabel?: string;
  emptyText?: string;
  disabled?: boolean;
  className?: string;
  id?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: true;
}) {
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.value === value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-haspopup="listbox"
          disabled={disabled}
          data-slot="combobox-trigger"
          className={cn(
            "flex h-(--control-h) w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-control border border-input bg-card px-3 text-left text-sm text-foreground transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive-text",
            !current && "text-muted-foreground",
            className,
          )}
          {...aria}
        >
          <span className="truncate">{current ? current.label : placeholder}</span>
          <CaretUpDownIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) min-w-56 p-0">
        <Command>
          <CommandInput aria-label={searchLabel} placeholder={`${searchLabel}…`} />
          <CommandList>
            <CommandEmpty>{emptyText}</CommandEmpty>
            <CommandGroup>
              {options.map((o) => (
                <CommandItem
                  key={o.value}
                  // cmdk keys items on `value`, so it must be unique; the label is
                  // what the search matches.
                  value={o.value}
                  keywords={[o.label]}
                  onSelect={() => {
                    onChange(o.value === value ? null : o.value);
                    setOpen(false);
                  }}
                  className={cn(o.value === value && "bg-selected")}
                >
                  <span className="flex-1 truncate">{o.label}</span>
                  <CheckIcon
                    aria-hidden
                    className={cn(
                      "text-selected-foreground",
                      o.value === value ? "visible" : "invisible",
                    )}
                  />
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export { Combobox };
