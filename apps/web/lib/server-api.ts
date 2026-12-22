import { meSchema, type Me } from "@pns/shared/users";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { webEnv } from "../env";
import { meCan } from "./api";
import type { Action } from "@pns/domain";
import { navAllowed, navItem, type NavKey } from "./nav";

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
    signal: AbortSignal.timeout(10_000), // then the error page with Retry (AC-23)
  });
}

/**
 * The signed in user, or a redirect to `/sign-in`. One `/me` call per render: the
 * layout and the page share it (React `cache`). A failure that is not a `401` throws,
 * so the app area's error page offers Retry (AC-23).
 */
export const requireMe = cache(async (): Promise<Me> => {
  const res = await serverGet("/api/v1/me");
  if (res.status === 401) redirect("/sign-in");
  if (!res.ok) throw new Error(`GET /api/v1/me answered ${res.status}`);
  return meSchema.parse(await res.json());
});

/** Like `requireMe`, and a role that needs two factor but has none goes to setup (AC-5). */
export async function requireReadyMe(): Promise<Me> {
  const me = await requireMe();
  if (me.mfa.required && !me.mfa.enabled) redirect("/account/security");
  return me;
}

/**
 * The route guard for a page under the shell (AC-16): a role that holds none of the
 * nav item's actions, or not the tab's own action, gets the not found page. Hiding is
 * only for comfort; the API refuses the action anyway (spec 0005).
 */
export async function requireNav(key: NavKey, tabAction?: Action): Promise<Me> {
  const me = await requireReadyMe();
  if (!navAllowed(navItem(key), me.permissions)) notFound();
  if (tabAction && !meCan(me, tabAction)) notFound();
  return me;
}
