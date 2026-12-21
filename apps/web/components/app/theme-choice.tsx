"use client";

import { useTheme } from "next-themes";
import { useId } from "react";
import { useHydrated } from "@/lib/hydrated";
import { cn } from "@/lib/utils";

export const THEME_OPTIONS = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "Match device" },
] as const;

/**
 * Appearance: Light, Dark or Match device (AC-4). Pill radios; the stored choice is
 * only known in the browser, so nothing is checked until hydration. The checked pill
 * has a blue edge (`--selected-foreground`, 3 to 1 or better on the sheet in both
 * themes) as well as the faint fill, so the state does not rest on the fill alone.
 */
export function ThemeChoice({ className }: { className?: string }) {
  const { theme, setTheme } = useTheme();
  const hydrated = useHydrated();
  const name = useId(); // two choices on one page stay two radio groups
  return (
    <fieldset className={cn("grid gap-2", className)}>
      <legend className="mb-2 text-xs text-muted-foreground">Appearance</legend>
      <div className="flex flex-wrap gap-2">
        {THEME_OPTIONS.map((o) => (
          <label
            key={o.value}
            className="relative inline-flex h-(--control-h) cursor-pointer items-center rounded-full border border-input bg-card px-4 text-sm has-checked:border-selected-foreground has-checked:bg-selected has-checked:font-medium has-checked:text-foreground has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring"
          >
            <input
              type="radio"
              name={name}
              value={o.value}
              className="sr-only"
              checked={hydrated && theme === o.value}
              disabled={!hydrated}
              onChange={() => setTheme(o.value)}
            />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
