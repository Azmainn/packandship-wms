import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type BrowserContext, type Page, type Response } from "@playwright/test";
import { lastMailLink, tempPath } from "./stack";
import { freshCode } from "./totp";

/**
 * Signing in, accepting an invite and setting up two factor, for every spec. The real
 * sign in limit (30 in 15 minutes per address, spec 0004) stays on, so a spec signs in
 * through the form only where that is what it tests. Everyone else reuses the session
 * the person got when they accepted their invite, saved here in one file per person.
 */
export const SESSIONS_DIR = tempPath("sessions");

interface Account {
  password: string;
  /** The two factor key, for a person who has it on. */
  secret: string | null;
  cookies: Awaited<ReturnType<BrowserContext["cookies"]>>;
}

const fileOf = (email: string) => join(SESSIONS_DIR, `${email}.json`);

export const account = (email: string): Account =>
  JSON.parse(readFileSync(fileOf(email), "utf8")) as Account;

/** Saves the session `page` is signed in with, and what a real sign in needs. */
export async function saveAccount(
  page: Page,
  email: string,
  password: string,
  secret: string | null = null,
) {
  const cookies = await page.context().cookies();
  mkdirSync(SESSIONS_DIR, { recursive: true });
  writeFileSync(fileOf(email), JSON.stringify({ password, secret, cookies } satisfies Account));
}

const onOverview = (page: Page) =>
  expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();

/**
 * Opens Overview in the person's saved session. Never end it: a test that signs out,
 * changes or resets a password, turns two factor on or off, or has an admin reset it,
 * uses `signInFresh` or saves the new session with `saveAccount`.
 */
export async function signInAs(page: Page, email: string) {
  // Leave first: a page still open for someone else would see the new person and reload
  // itself (`lib/signed-in-as.ts`), which cuts off the page opened here.
  await page.goto("about:blank");
  await page.context().addCookies(account(email).cookies);
  await page.goto("/");
  await expect(page, `the saved session of ${email} was ended by an earlier test`).not.toHaveURL(
    /\/sign-in/,
  );
  await onOverview(page);
}

/** A real sign in, password then code, from the sign in page to Overview. */
export async function submitSignIn(
  page: Page,
  email: string,
  { password, secret }: Pick<Account, "password" | "secret"> = account(email),
) {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  if (secret) {
    await expect(page).toHaveURL(/\/sign-in\/code$/);
    await page.getByLabel(/Six digit code/).fill(await freshCode(secret));
    await page.getByRole("button", { name: "Continue" }).click();
  }
  await onOverview(page);
}

/** A real sign in with a session of its own. Counts toward the limit. */
export async function signInFresh(page: Page, email: string) {
  await page.goto("/sign-in");
  await submitSignIn(page, email);
}

/** Signs out from the user menu at the foot of the sidebar (spec 0008). */
export async function signOut(page: Page) {
  await page.getByRole("button", { name: /^Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
}

/**
 * Drops the session without signing out. Leaves the page first: one that is still
 * loading data would see its session gone and open sign in, over the next `goto`.
 */
export async function dropSession(page: Page) {
  await page.goto("about:blank");
  await page.context().clearCookies();
}

/**
 * The network goes and comes back, as this page notices it: every query on screen is read
 * again. Resolves once the reads of `paths` were refused, for a session that has ended.
 * A reconnect joins a read that is still on its way from before the session ended, and that
 * one is answered as signed in, so the network comes back until each read was refused.
 */
export async function reconnectRefused(page: Page, paths: readonly string[]) {
  const waiting = new Set(paths);
  const seen = (response: Response) => {
    if (response.status() === 401) waiting.delete(new URL(response.url()).pathname);
  };
  page.on("response", seen);
  await expect(async () => {
    await page.evaluate(() => {
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event("online"));
    });
    await expect.poll(() => [...waiting], { timeout: 2_000 }).toEqual([]);
  }).toPass({ timeout: 20_000 });
  page.off("response", seen);
}

export async function setPassword(page: Page, password: string) {
  await page.getByLabel("New password (at least 12 characters)").fill(password);
  await page.getByLabel("Type it again").fill(password);
}

/** Turns two factor on from the security page. */
export async function setUpTwoFactor(page: Page, password: string) {
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Set up two factor" }).click();
  await expect(page.getByAltText("QR code for your authenticator app")).toBeVisible();
  const codes = page.getByTestId("backup-codes").locator("span");
  await expect(codes).toHaveCount(10);
  const backupCodes = await codes.allTextContents();
  const secret = (await page.getByTestId("totp-secret").textContent()) ?? "";
  await page.getByLabel("Six digit code").fill(await freshCode(secret));
  await page.getByRole("button", { name: "Turn on two factor" }).click();
  await expect(page.getByText("Two factor is on")).toBeVisible();
  await expect(page.getByText("On", { exact: true })).toBeVisible();
  return { secret, backupCodes };
}

/**
 * Sends an invite from the signed in admin's browser, as the invite form would: a
 * warehouse role for the first warehouse, a client role for ACME.
 */
export async function invite(page: Page, person: { email: string; name: string; role: string }) {
  const status = await page.evaluate(async (p) => {
    const options = (await (await fetch("/api/v1/invites/options")).json()) as {
      clients: { id: string; code: string }[];
      warehouses: { id: string }[];
    };
    const scope = p.role.startsWith("client_")
      ? { clientIds: options.clients.filter((c) => c.code === "ACME").map((c) => c.id) }
      : ["supervisor", "operator"].includes(p.role)
        ? { warehouseIds: [options.warehouses[0]!.id] }
        : {};
    const res = await fetch("/api/v1/invites", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...p, ...scope }),
    });
    return res.status;
  }, person);
  expect(status, `invite ${person.role}`).toBeLessThan(300);
}

/**
 * Accepts the invite in the newest mail to `email`, sets up two factor when the role
 * needs it, and saves the session. Ends on Overview, or on the security page.
 */
export async function acceptInvite(
  page: Page,
  email: string,
  password: string,
  { needsTwoFactor = false } = {},
) {
  await page.goto(lastMailLink(email));
  await setPassword(page, password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(needsTwoFactor ? /\/account\/security$/ : /\/$/);
  const secret = needsTwoFactor ? (await setUpTwoFactor(page, password)).secret : null;
  await saveAccount(page, email, password, secret);
}
