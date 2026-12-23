import type { ReactNode } from "react";

/**
 * The title bar at the top of the frame (spec 0011): the title with its description
 * beside it, ONE slot for the single main action, so a page cannot have two, and the
 * optional pill tabs in a row of their own. Below 768 px the shell puts its menu button
 * in `menuButton` and the description drops under the title.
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
    <header data-slot="page-header" className={className}>
      <div
        data-slot="title-bar"
        className="flex min-h-13 items-center gap-3 border-b border-border py-2 pr-4 pl-5"
      >
        {/* Pulled left by the button's own inset, so its icon sits on the 20 px line. */}
        {menuButton ? <div className="-ml-3 md:hidden">{menuButton}</div> : null}
        <div className="min-w-0 flex-1 md:flex md:flex-wrap md:items-baseline md:gap-x-3">
          <h1 className="text-md font-semibold">{title}</h1>
          {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
      {tabs ? <div className="px-4 py-3">{tabs}</div> : null}
    </header>
  );
}

export { PageHeader };
