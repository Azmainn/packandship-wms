"use client";

import {
  ArrowUUpLeftIcon,
  ChartBarIcon,
  GearSixIcon,
  HouseIcon,
  PackageIcon,
  ReceiptIcon,
  SidebarSimpleIcon,
  StackIcon,
  StorefrontIcon,
  TruckIcon,
  UsersIcon,
  WalletIcon,
  WarehouseIcon,
  type Icon,
} from "@phosphor-icons/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { activeNav, navFor, type NavKey } from "@/lib/nav";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ClientSwitcher } from "./client-switcher";
import { UserMenu, type ShellUser } from "./user-menu";

const ICONS: Record<NavKey, Icon> = {
  overview: HouseIcon,
  orders: ReceiptIcon,
  dispatch: TruckIcon,
  inventory: StackIcon,
  warehouse: WarehouseIcon,
  shipments: PackageIcon,
  returns: ArrowUUpLeftIcon,
  stores: StorefrontIcon,
  users: UsersIcon,
  billing: WalletIcon,
  reports: ChartBarIcon,
  settings: GearSixIcon,
};

const BRAND = "Pack&Ship";

/**
 * The sidebar's contents (spec 0008 AC-13 to AC-15): the text mark with the collapse
 * button, the client switcher, one flat list of the items the role may use, and the
 * user menu at the foot. No dividers, headings or nested items. The active item has
 * a grey fill, dark text and a dark icon (spec 0011): no blue, no glow, no edge bar.
 */
export function SidebarContents({
  user,
  permissions,
  rail,
  headerButton,
  onNavigate,
}: {
  user: ShellUser;
  permissions: readonly string[];
  rail: boolean;
  /** Collapse or expand (wide screens) or Close (the slide over). */
  headerButton: ReactNode;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const items = navFor(permissions);
  const active = activeNav(pathname, items);
  return (
    <div className="flex h-full flex-col gap-4 p-2">
      <div className={cn("flex items-center gap-2", rail ? "justify-center" : "pl-2")}>
        {rail ? null : (
          <p className="flex-1 truncate text-md font-semibold text-sidebar-foreground">{BRAND}</p>
        )}
        {headerButton}
      </div>
      <ClientSwitcher rail={rail} />
      <nav aria-label="Main" className="min-h-0 flex-1 overflow-y-auto">
        <ul className="grid gap-0.5">
          {items.map((item) => {
            const Glyph = ICONS[item.key];
            const on = item.key === active;
            const link = (
              <Link
                href={item.href}
                aria-current={on ? "page" : undefined}
                {...(onNavigate ? { onClick: onNavigate } : {})}
                className={cn(
                  "group flex min-h-(--control-h) items-center gap-3 rounded-row text-sm no-underline transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                  rail ? "justify-center" : "px-2",
                  on
                    ? "bg-nav-active font-medium text-foreground"
                    : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
                )}
              >
                <Glyph
                  aria-hidden
                  weight={on ? "regular" : "light"}
                  className={cn(
                    "size-4 shrink-0",
                    on ? "text-foreground" : "text-subtle group-hover:text-foreground",
                  )}
                />
                <span className={rail ? "sr-only" : "truncate"}>{item.label}</span>
              </Link>
            );
            return (
              <li key={item.key}>
                {rail ? (
                  <Tooltip>
                    <TooltipTrigger asChild>{link}</TooltipTrigger>
                    <TooltipContent side="right">{item.label}</TooltipContent>
                  </Tooltip>
                ) : (
                  link
                )}
              </li>
            );
          })}
        </ul>
      </nav>
      <UserMenu user={user} rail={rail} />
    </div>
  );
}

export function CollapseButton({ rail, onToggle }: { rail: boolean; onToggle: () => void }) {
  const label = rail ? "Expand sidebar" : "Collapse sidebar";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onToggle}
          aria-label={label}
          aria-expanded={!rail}
          className="inline-flex size-(--control-h) shrink-0 cursor-pointer items-center justify-center rounded-control text-muted-foreground hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <SidebarSimpleIcon aria-hidden className="size-4" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}
