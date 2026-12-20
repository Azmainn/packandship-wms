"use client";

import { useEffect, useState } from "react";
import { healthSchema, type Health } from "../health-schema";

/** Calls the API through the same origin proxy, exactly as every later screen will. */
export function HealthStatus() {
  const [health, setHealth] = useState<Health | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    fetch("/api/health", { cache: "no-store" })
      .then((res) => res.json())
      // Validate the boundary (CLAUDE.md rule 10); a bad body shows the failure state.
      .then((body: unknown) => setHealth(healthSchema.parse(body)))
      .catch(() => setFailed(true));
  }, []);

  if (failed) return <p data-testid="health">API unreachable</p>;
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
