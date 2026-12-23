import type { ReactNode } from "react";
import { ShellMenuButton } from "@/components/shell/shell-context";
import { cn } from "@/lib/utils";
import { PageHeader } from "./page-header";

/**
 * One page inside the shell's frame (spec 0011): the title bar (with the shell's menu
 * button below 768 px and ONE main action slot), the tabs row, then the body. The body
 * has no surface of its own; `flush` drops its side padding, for a page whose body is a list
 * that runs from edge to edge. Each entry of `sheets` is a Sheet section under the body
 * (Overview's "Your clients", say).
 */
export function AppPage({
  title,
  description,
  tabs,
  action,
  sheets,
  flush = false,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  tabs?: ReactNode;
  action?: ReactNode;
  sheets?: ReactNode;
  flush?: boolean;
  children: ReactNode;
}) {
  return (
    <div data-slot="app-page">
      <PageHeader
        title={title}
        description={description}
        tabs={tabs}
        action={action}
        menuButton={<ShellMenuButton />}
      />
      <div data-slot="page-body" className={cn(flush ? "pb-4" : "p-4")}>
        {children}
      </div>
      {sheets ? <div className="grid grid-cols-1 gap-4 px-4 pb-4">{sheets}</div> : null}
    </div>
  );
}
