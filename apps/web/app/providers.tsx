"use client";

import { IconContext } from "@phosphor-icons/react";
import { ThemeProvider } from "next-themes";
import type { ReactNode } from "react";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";

const ICONS = { weight: "light" } as const;

/**
 * Browser side providers for every page: theme (light unless the user picks
 * otherwise, AC-4), Phosphor Light icons, one tooltip provider and the one Toaster.
 * Queries have no client here: `UserQueryScope` gives each signed in user their own.
 */
export function Providers({ children }: { children: ReactNode }) {
  return (
    <ThemeProvider attribute="class" defaultTheme="light" enableSystem disableTransitionOnChange>
      <IconContext.Provider value={ICONS}>
        <TooltipProvider>
          {children}
          <Toaster />
        </TooltipProvider>
      </IconContext.Provider>
    </ThemeProvider>
  );
}
