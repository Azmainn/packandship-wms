"use client";

import { AppPage } from "@/components/app/app-page";
import { ErrorState } from "@/components/app/states";
import { reloadPage } from "@/lib/reload-page";

/** A page or `/me` failed (not a 401): say so and offer Retry (AC-23). */
export default function AppError({ error }: { error: Error }) {
  return (
    <AppPage title="Something went wrong">
      <ErrorState error={error} onRetry={reloadPage} />
    </AppPage>
  );
}
