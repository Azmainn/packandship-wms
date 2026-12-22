import { AppPage } from "@/components/app/app-page";
import { requireNav } from "@/lib/server-api";
import { HealthStatus } from "./health-status";

export default async function Home() {
  await requireNav("overview");
  return (
    <AppPage title="Overview">
      <HealthStatus />
    </AppPage>
  );
}
