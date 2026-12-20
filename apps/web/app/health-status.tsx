"use client";

import { useEffect, useState } from "react";

type Health = { status: string; details?: Record<string, { status: string }> };

/** Calls the API through the same origin proxy, exactly as every later screen will. */
export function HealthStatus() {
  const [health, setHealth] = useState<Health | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    fetch("/api/health", { cache: "no-store" })
      .then((res) => res.json() as Promise<Health>)
      .then(setHealth)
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
        {Object.entries(health.details ?? {}).map(([name, d]) => (
          <li key={name}>
            {name}: {d.status}
          </li>
        ))}
      </ul>
    </div>
  );
}
