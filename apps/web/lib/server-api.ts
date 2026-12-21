import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { webEnv } from "../env";
import { meSchema, type Me } from "./api";

/**
 * Server side GET to the API (spec 0004: server components only read). Forwards
 * the browser's cookies; never sends a write, so every change stays a browser
 * request the CSRF guard can check.
 */
async function serverGet(path: string): Promise<Response> {
  // The raw header, byte for byte: the signed session cookie must not be re-encoded.
  const cookie = (await headers()).get("cookie");
  return fetch(`${webEnv.API_INTERNAL_URL}${path}`, {
    headers: cookie ? { cookie } : {},
    cache: "no-store",
  });
}

/** The signed in user, or a redirect to `/sign-in`. */
export async function requireMe(): Promise<Me> {
  const res = await serverGet("/api/v1/me");
  if (res.status === 401) redirect("/sign-in");
  if (!res.ok) throw new Error(`GET /api/v1/me answered ${res.status}`);
  return meSchema.parse(await res.json());
}

/** Like `requireMe`, and a role that needs two factor but has none goes to setup (AC-5). */
export async function requireReadyMe(): Promise<Me> {
  const me = await requireMe();
  if (me.mfa.required && !me.mfa.enabled) redirect("/account/security");
  return me;
}
