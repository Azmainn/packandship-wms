"use client";

import { Sheet } from "@/components/app/sheet";
import { ErrorState } from "@/components/app/states";
import { reloadPage } from "@/lib/reload-page";

/**
 * Outside the shell: when `/me` itself cannot be loaded (not a 401), the app area's
 * layout fails and this page offers Retry (AC-23).
 */
export default function RootError({ error }: { error: Error }) {
  return (
    <main className="grid min-h-dvh place-items-center p-4">
      <Sheet size="narrow">
        <ErrorState title="The app could not be loaded" error={error} onRetry={reloadPage} />
      </Sheet>
    </main>
  );
}
