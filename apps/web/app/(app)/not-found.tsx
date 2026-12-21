import Link from "next/link";
import { AppPage } from "@/components/app/app-page";
import { EmptyState } from "@/components/app/states";

/** One not found page for unknown URLs and for items a role may not use (AC-16). */
export default function NotFound() {
  return (
    <AppPage title="Not found">
      <EmptyState
        title="This page does not exist"
        description="Check the address, or go back to the overview."
        action={<Link href="/">Go to Overview</Link>}
      />
    </AppPage>
  );
}
