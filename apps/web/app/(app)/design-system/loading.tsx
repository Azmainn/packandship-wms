import { Skeleton } from "@/components/ui/skeleton";

/**
 * While a page under the shell loads (AC-23). Only on pages with no route guard: a
 * loading screen makes Next start the response early, so a guarded page's
 * `notFound()` would then answer 200 instead of 404 (AC-16). Guarded pages are one
 * fast `/me` call; their lists show the table's own loading rows.
 */
export default function Loading() {
  return (
    <div className="grid gap-4" aria-busy="true" aria-label="Loading">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}
