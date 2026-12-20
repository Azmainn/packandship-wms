import { HealthStatus } from "./health-status";

export default function Home() {
  return (
    <main className="sheet wide">
      <p className="label">Overview</p>
      <h1>Pack and Ship</h1>
      <HealthStatus />
    </main>
  );
}
