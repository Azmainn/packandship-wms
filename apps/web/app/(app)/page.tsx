import { AppPage } from "@/components/app/app-page";
import { HealthStatus } from "./health-status";

export default function Home() {
  return (
    <AppPage title="Overview">
      <HealthStatus />
    </AppPage>
  );
}
