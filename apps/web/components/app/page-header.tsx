import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * A page's title strip (spec 0008): the title, optional pill tabs, and ONE slot for
 * the single main action, so a page cannot have two. Below 768 px the shell puts its
 * menu button in `menuButton`.
 */
function PageHeader({
  title,
  description,
  tabs,
  action,
  menuButton,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  tabs?: ReactNode;
  action?: ReactNode;
  menuButton?: ReactNode;
  className?: string;
}) {
  return (
    <header data-slot="page-header" className={cn("grid gap-4", className)}>
      <div className="flex flex-wrap items-center gap-3">
        {menuButton ? <div className="md:hidden">{menuButton}</div> : null}
        <div className="grid min-w-0 flex-1 gap-1">
          <h1 className="text-xl font-semibold">{title}</h1>
          {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
      {tabs}
    </header>
  );
}

export { PageHeader };
