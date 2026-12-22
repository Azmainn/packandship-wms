import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { OPERATOR, OPERATOR_FINAL_PASSWORD } from "./users";

/**
 * The operator's signed in session, saved once per run and reused by every app spec.
 * Signing in per test would pass the real sign in limit (30 in 15 minutes per address,
 * spec 0004), which the e2e stack keeps on. The file sits in the temp folder and is
 * deleted by global setup, so a run never starts from an old session.
 */
export const SESSION_FILE = join(tmpdir(), "pns-e2e-operator-session.json");

/**
 * Drops the session without signing out. Leaves the page first: one that is still
 * loading data would see its session gone and open sign in, over the next `goto`.
 */
export async function dropSession(page: Page) {
  await page.goto("about:blank");
  await page.context().clearCookies();
}

/** Signs the operator in, reusing the saved session when it still works. Ends on `/`. */
export async function signIn(page: Page) {
  if (existsSync(SESSION_FILE)) {
    const { readFile } = await import("node:fs/promises");
    const state = JSON.parse(await readFile(SESSION_FILE, "utf8")) as {
      cookies: Parameters<ReturnType<Page["context"]>["addCookies"]>[0];
    };
    await page.context().addCookies(state.cookies);
    await page.goto("/");
    if (!/\/sign-in/.test(page.url())) {
      await expect(page).toHaveURL(/\/$/);
      return;
    }
    await dropSession(page);
  }
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(OPERATOR);
  await page.getByLabel("Password").fill(OPERATOR_FINAL_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.context().storageState({ path: SESSION_FILE });
}
