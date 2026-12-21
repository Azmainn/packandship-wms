import { webEnv } from "../../env";

// Render's health check for the web service (spec 0007, AC-10). Answers from this
// process alone, so an API outage never makes Render restart the web app.
export const dynamic = "force-dynamic";

export function GET(): Response {
  return Response.json(
    { status: "ok", release: webEnv.release },
    { headers: { "cache-control": "no-store" } },
  );
}
