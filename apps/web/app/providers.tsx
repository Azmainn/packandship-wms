"use client";

import { IconContext } from "@phosphor-icons/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "next-themes";
import { useState, type ReactNode } from "react";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";

const ICONS = { weight: "light" } as const;

/**
 * Browser side providers for every page: theme (light unless the user picks
 * otherwise, AC-4), one TanStack Query client, Phosphor Light icons, one tooltip
 * provider and the one Toaster.
 */
export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
      }),
  );
  return (
    <ThemeProvider attribute="class" defaultTheme="light" enableSystem disableTransitionOnChange>
      <QueryClientProvider client={queryClient}>
        <IconContext.Provider value={ICONS}>
          <TooltipProvider>
            {children}
            <Toaster />
          </TooltipProvider>
        </IconContext.Provider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
