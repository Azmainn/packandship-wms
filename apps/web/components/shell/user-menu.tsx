"use client";

import { CaretUpDownIcon, ShieldCheckIcon, SignOutIcon } from "@phosphor-icons/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { z } from "zod";
import { api } from "@/lib/api";
import { roleLabel } from "@/lib/nav";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useClientPick } from "./use-client-pick";

export interface ShellUser {
  name: string | null;
  email: string | null;
  role: string;
}

/** The user menu at the foot of the sidebar: name, role, Account security, Sign out. */
export function UserMenu({ user, rail }: { user: ShellUser; rail: boolean }) {
  const router = useRouter();
  const [, setPick] = useClientPick();
  const who = user.name?.trim() || user.email || "Signed in";
  const role = roleLabel(user.role);

  async function signOut() {
    await api("/api/auth/sign-out", { body: {}, schema: z.unknown() }).catch(() => undefined);
    setPick(null); // the pick is cleared at sign out (AC-18)
    router.replace("/sign-in");
    router.refresh();
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn(
          "flex min-h-(--control-h) w-full cursor-pointer items-center gap-2 rounded-control text-left text-sidebar-foreground hover:bg-sidebar-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
          rail ? "justify-center" : "px-2 py-1",
        )}
      >
        {/* The name starts with what is on screen, so speech input can use it. */}
        <span className="sr-only">Account menu: </span>
        <span
          aria-hidden
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-sidebar-accent text-sm font-semibold"
        >
          {who.charAt(0).toUpperCase()}
        </span>
        {rail ? (
          <span className="sr-only">
            {who} {role}
          </span>
        ) : (
          <>
            <span className="grid min-w-0 flex-1">
              <span className="truncate text-sm font-medium">{who}</span>
              <span className="truncate text-xs text-muted-foreground">{role}</span>
            </span>
            <CaretUpDownIcon aria-hidden className="size-4 text-muted-foreground" />
          </>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent side={rail ? "right" : "top"} align="start" className="w-56">
        <DropdownMenuItem asChild>
          <Link href="/account/security">
            <ShieldCheckIcon aria-hidden />
            Account security
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void signOut()}>
          <SignOutIcon aria-hidden />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
