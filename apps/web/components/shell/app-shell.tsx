"use client";

import { Dialog as DialogPrimitive } from "radix-ui";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { DialogCloseButton, OVERLAY } from "@/components/ui/dialog";
import { useHydrated } from "@/lib/hydrated";
import { writeCookie } from "@/lib/context";
import { SIDEBAR_COOKIE } from "@/lib/shell";
import { cn } from "@/lib/utils";
import { ShellMenuContext } from "./shell-context";
import { CollapseButton, SidebarContents } from "./sidebar";
import type { ShellUser } from "./user-menu";

/**
 * The app shell (spec 0008 AC-12 to AC-14, AC-22; look: spec 0011): a skip link first,
 * the sidebar on the grey ground (open or a rail, from 768 px up), and the page in one
 * white frame beside it. Below 768 px the frame fills the screen and a slide over menu
 * opens from the menu button in each page's title bar. No top bar.
 */
export function AppShell({
  user,
  permissions,
  initialRail,
  children,
}: {
  user: ShellUser;
  permissions: readonly string[];
  initialRail: boolean;
  children: ReactNode;
}) {
  const [rail, setRail] = useState(initialRail);
  const [menuOpen, setMenuOpen] = useState(false);
  const toggle = useCallback(() => {
    setRail((r) => {
      const next = !r;
      writeCookie(SIDEBAR_COOKIE, next ? "rail" : "open");
      return next;
    });
  }, []);
  const openMenu = useCallback(() => setMenuOpen(true), []);
  // The slide over exists only below 768 px: when the window grows past that (a
  // tablet turned on its side) close it, or it would stay open unseen and keep the
  // page inert and hidden from screen readers.
  useEffect(() => {
    const wide = window.matchMedia("(min-width: 768px)");
    const close = () => {
      if (wide.matches) setMenuOpen(false);
    };
    wide.addEventListener("change", close);
    return () => wide.removeEventListener("change", close);
  }, []);
  // Marks the shell as interactive, for the browser tests.
  const hydrated = useHydrated();

  return (
    <ShellMenuContext.Provider value={openMenu}>
      <a
        href="#content"
        className="sr-only z-50 rounded-full bg-card px-4 py-2 text-sm shadow-raised focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        Skip to content
      </a>
      <div
        className="flex min-h-dvh bg-background"
        data-shell=""
        data-shell-rail={rail || undefined}
        data-shell-ready={hydrated || undefined}
      >
        <aside
          data-slot="sidebar"
          data-rail={rail || undefined}
          className={cn(
            "sticky top-0 hidden h-dvh shrink-0 bg-sidebar md:block",
            rail ? "w-(--sidebar-rail-width)" : "w-(--sidebar-width)",
          )}
        >
          <SidebarContents
            user={user}
            permissions={permissions}
            rail={rail}
            headerButton={<CollapseButton rail={rail} onToggle={toggle} />}
          />
        </aside>
        <DialogPrimitive.Root open={menuOpen} onOpenChange={setMenuOpen}>
          <DialogPrimitive.Portal>
            <DialogPrimitive.Overlay className={cn(OVERLAY, "md:hidden")} />
            <DialogPrimitive.Content
              aria-describedby={undefined}
              className="fixed inset-y-0 left-0 z-50 w-(--sidebar-width) bg-sidebar shadow-raised motion-safe:animate-menu-in md:hidden"
            >
              <DialogPrimitive.Title className="sr-only">Menu</DialogPrimitive.Title>
              <SidebarContents
                user={user}
                permissions={permissions}
                rail={false}
                headerButton={<DialogCloseButton />}
                onNavigate={() => setMenuOpen(false)}
              />
            </DialogPrimitive.Content>
          </DialogPrimitive.Portal>
        </DialogPrimitive.Root>
        <main
          id="content"
          tabIndex={-1}
          className="flex min-w-0 flex-1 flex-col outline-none md:py-2 md:pr-2" // token-exempt: only the skip link focuses it
        >
          <div
            data-slot="frame"
            className="flex-1 bg-card text-card-foreground md:rounded-frame md:border md:border-sheet-line"
          >
            {children}
          </div>
        </main>
      </div>
    </ShellMenuContext.Provider>
  );
}
