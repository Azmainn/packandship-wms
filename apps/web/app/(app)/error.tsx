"use client";

import { AppPage } from "@/components/app/app-page";
import { ErrorState } from "@/components/app/states";

/** A page or `/me` failed (not a 401): say so and offer Retry (AC-23). */
/**
 * Retry loads the page again. Next's `reset` only re-renders the client tree, so a
 * failed server render (the layout's `/me`) would never be fetched again.
 */
function retry() {
  window.location.reload();
}

export default function AppError({ error }: { error: Error }) {
  return (
    <AppPage title="Something went wrong">
      <ErrorState error={error} onRetry={retry} />
    </AppPage>
  );
}
