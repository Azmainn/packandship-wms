import { InfoIcon, WarningCircleIcon } from "@phosphor-icons/react/ssr";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { messageOf } from "@/lib/api";
import { cn } from "@/lib/utils";

// Icons from `/ssr` ignore the app's icon settings, so each one passes its weight.

/** An empty list or panel: icon, title, one sentence, optional action (spec 0008). */
function EmptyState({
  title,
  description,
  action,
  icon,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  icon?: ReactNode;
  className?: string;
}) {
  return (
    <div
      data-slot="empty-state"
      className={cn("grid justify-items-center gap-2 px-6 py-12 text-center", className)}
    >
      <span aria-hidden className="text-subtle [&_svg]:size-8">
        {icon ?? <InfoIcon weight="light" />}
      </span>
      <p className="text-base font-medium">{title}</p>
      {description ? <p className="max-w-md text-sm text-muted-foreground">{description}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

/**
 * A failed load: the message from `messageOf` and a Retry. Announced when it appears.
 */
function ErrorState({
  error,
  title = "This could not be loaded",
  onRetry,
  className,
}: {
  error: unknown;
  title?: ReactNode;
  onRetry?: () => void;
  className?: string;
}) {
  return (
    <div
      data-slot="error-state"
      role="alert"
      className={cn("grid justify-items-center gap-2 px-6 py-12 text-center", className)}
    >
      <WarningCircleIcon weight="light" aria-hidden className="size-8 text-destructive-text" />
      <p className="text-base font-medium">{title}</p>
      <p className="max-w-md text-sm text-muted-foreground">{messageOf(error)}</p>
      {onRetry ? (
        <Button className="mt-2" onClick={onRetry}>
          Retry
        </Button>
      ) : null}
    </div>
  );
}

/** Above loaded data whose refresh failed: it stays on screen, and this says it may be old. */
function StaleNote({ what, onRetry }: { what: string; onRetry?: (() => void) | undefined }) {
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 text-sm">
      This {what} could not be refreshed, so it may be out of date.
      {onRetry ? (
        <Button size="sm" onClick={onRetry}>
          Retry
        </Button>
      ) : null}
    </div>
  );
}

export { EmptyState, ErrorState, StaleNote };
