import type { ReactNode } from "react";
import { ShellMenuButton } from "@/components/shell/shell-context";
import { PageHeader } from "./page-header";
import { Sheet } from "./sheet";

/**
 * One page under the shell: the title strip (with the shell's menu button below
 * 768 px and ONE main action slot) over a white sheet.
 */
export function AppPage({
  title,
  description,
  tabs,
  action,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  tabs?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="grid w-full gap-4">
      <PageHeader
        title={title}
        description={description}
        tabs={tabs}
        action={action}
        menuButton={<ShellMenuButton />}
      />
      <Sheet>{children}</Sheet>
    </div>
  );
}
