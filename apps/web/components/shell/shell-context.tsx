"use client";

import { ListIcon } from "@phosphor-icons/react";
import { createContext, useContext } from "react";
import { Button } from "@/components/ui/button";

/** Lets a page's title strip open the shell's slide over menu below 768 px (AC-14). */
export const ShellMenuContext = createContext<(() => void) | null>(null);

/**
 * The menu button a page puts in its PageHeader's `menuButton` slot. PageHeader shows
 * it below 768 px only. Outside the shell it renders nothing.
 */
export function ShellMenuButton() {
  const openMenu = useContext(ShellMenuContext);
  if (!openMenu) return null;
  return (
    <Button variant="ghost" size="icon" onClick={openMenu} aria-label="Open menu">
      <ListIcon aria-hidden className="size-5" />
    </Button>
  );
}
