import { HealthStatus } from "./health-status";

export default function Home() {
  return (
    <main
      style={{
        maxWidth: 560,
        margin: "64px auto",
        background: "#fff",
        padding: 32,
        borderRadius: 8,
        border: "1px solid #e5e5e5",
      }}
    >
      <p
        style={{
          color: "#6b6b6b",
          fontSize: 12,
          textTransform: "uppercase",
          letterSpacing: 1,
          margin: 0,
        }}
      >
        Scaffold
      </p>
      <h1 style={{ fontSize: 22, fontWeight: 600, margin: "4px 0 24px" }}>Pack and Ship</h1>
      <HealthStatus />
    </main>
  );
}
