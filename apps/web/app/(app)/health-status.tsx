"use client";

import { useQuery } from "@tanstack/react-query";
import { loadHealth } from "@/lib/health";

/** Whether the API, its database and its queue are up. */
export function HealthStatus() {
  const { data: health, isError } = useQuery({ queryKey: ["health"], queryFn: loadHealth });

  if (isError) return <p data-testid="health">API unreachable</p>;
  if (!health) return <p data-testid="health">Checking…</p>;
  return (
    <div data-testid="health">
      <p>
        API: <strong>{health.status}</strong>
      </p>
      <ul>
        {Object.entries(health.details).map(([name, d]) => (
          <li key={name}>
            {name}: {d.status}
          </li>
        ))}
      </ul>
    </div>
  );
}
