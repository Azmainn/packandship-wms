import Link from "next/link";
import type { ReactNode } from "react";
import { tabActiveClass, tabClass, tabListClass } from "@/components/ui/tab-classes";
import { cn } from "@/lib/utils";

/** Page level pill tabs: links with their own URL (spec 0008). */
function TabLinks({
  label,
  items,
  className,
}: {
  /** Names the tab list for screen readers ("User management sections"). */
  label: string;
  items: readonly {
    href: string;
    label: string;
    active: boolean;
    /** After the label: how many the tab holds. */
    after?: ReactNode;
  }[];
  className?: string;
}) {
  return (
    <nav aria-label={label} data-slot="tab-links">
      <ul className={cn(tabListClass, className)}>
        {items.map((item) => (
          <li key={item.href}>
            <Link
              href={item.href}
              aria-current={item.active ? "page" : undefined}
              className={cn(tabClass, item.active && tabActiveClass)}
            >
              {item.label}
              {item.after}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export { TabLinks };
