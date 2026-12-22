import { readFileSync } from "node:fs";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { seriousAxe } from "./axe";
import { dropSession } from "./session";
import { lastMailLink, readState } from "./stack";
import { freshCode } from "./totp";
import { ADMIN_FILE, ADMIN_PASSWORD } from "./users";

// Spec 0009 AC-13, the tenant isolation thread in a real browser: the admin creates
// clients A and B on Store management, invites a client admin for A from A's drawer;
// that user sees only A, and B is "not available" on screen and 404 in the API. A
// client viewer invited for B sees only B. Last, the admin finds the AC-11 audit
// rows, none holding an email, a name or a code. Made up users and clients only.
test.describe.configure({ mode: "serial" });

const A = { name: "Alpha Thread Co", code: "THRA" };
const B = { name: "Beta Thread Co", code: "BETATH" };
const CLIENT_ADMIN_A = "thread.admin.a@example.com";
const VIEWER_B = "thread.viewer.b@example.com";
const PASSWORD = "thread user long passphrase 9";
const startedAt = new Date(Date.now() - 2_000).toISOString();

let adminContext: BrowserContext;
let admin: Page;
const ids = { a: "", b: "", adminUser: "", clientAdmin: "", viewer: "" };

const secrets = () => JSON.parse(readFileSync(ADMIN_FILE, "utf8")) as { secret: string };

/** A JSON GET from the page's own session, as the browser's code would make it. */
async function getJson(page: Page, path: string) {
  return page.evaluate(async (p) => {
    const res = await fetch(p);
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }, path);
}

async function ready(page: Page) {
  await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
}

async function accept(page: Page, email: string) {
  await page.goto(lastMailLink(email));
  await page.getByLabel("New password (at least 12 characters)").fill(PASSWORD);
  await page.getByLabel("Type it again").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
}

const yourClients = (page: Page) => page.getByTestId("your-clients");

/** The client rows of the "Your clients" table, by name. */
async function listedClients(page: Page) {
  const table = yourClients(page).getByRole("table", { name: "Clients" });
  await expect(table.locator("[data-row-id]").first()).toBeVisible();
  return (await table.locator("[data-row-id] td:first-child").allTextContents()).sort();
}

/** The three refusals for a client outside the caller's scope (AC-10, AC-6). */
async function refusedOutside(page: Page, otherId: string) {
  await page.goto(`/?client=${otherId}`);
  const drawer = page.getByRole("dialog", { name: "Client" });
  await expect(drawer.getByText("Not available")).toBeVisible();
  await expect(drawer.getByRole("link", { name: "Invite user" })).toHaveCount(0);

  expect((await page.goto("/stores"))?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "Not found" })).toBeVisible();

  const one = await getJson(page, `/api/v1/clients/${otherId}`);
  expect(one).toEqual({ status: 404, body: { code: "NOT_FOUND", message: "Client not found" } });
}

test.beforeAll(async ({ browser }) => {
  adminContext = await browser.newContext();
  admin = await adminContext.newPage();
  await admin.goto("/sign-in");
  await admin.getByLabel("Email").fill(readState().firstAdminEmail);
  await admin.getByLabel("Password").fill(ADMIN_PASSWORD);
  await admin.getByRole("button", { name: "Sign in" }).click();
  await expect(admin).toHaveURL(/\/sign-in\/code$/);
  await admin.getByLabel(/Six digit code/).fill(await freshCode(secrets().secret));
  await admin.getByRole("button", { name: "Continue" }).click();
  await expect(admin.getByRole("heading", { name: "Overview" })).toBeVisible();
  ids.adminUser = String((await getJson(admin, "/api/v1/me")).body.id);
});

test.afterAll(async () => {
  await adminContext.close();
});

test("the admin creates two clients on Store management (AC-8)", async () => {
  // An admin manages clients, so Overview has no "Your clients" sheet (AC-10).
  await ready(admin);
  await expect(yourClients(admin)).toHaveCount(0);

  await admin
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Store management" })
    .click();
  await expect(admin.getByRole("heading", { name: "Store management" })).toBeVisible();
  await ready(admin);
  const table = admin.getByRole("table", { name: "Clients" });
  await expect(table.getByRole("columnheader")).toHaveText(["Name", "Code", "Warehouse", "Status"]);
  await expect(table.locator("[data-row-id]").first()).toBeVisible();

  // A: the code follows the name, then keeps what the person typed, in capitals.
  await admin.getByRole("button", { name: "New client" }).click();
  let dialog = admin.getByRole("dialog", { name: "New client" });
  await dialog.getByLabel("Name").fill(A.name);
  await expect(dialog.getByLabel("Code")).toHaveValue("ALPHAT");
  await expect(
    dialog.getByText("2 to 12 letters, digits or hyphens. It cannot be changed later."),
  ).toBeVisible();
  await dialog.getByLabel("Code").fill(A.code.toLowerCase());
  await expect(dialog.getByLabel("Code")).toHaveValue(A.code);
  await dialog.getByLabel("Name").fill(`${A.name} `);
  await expect(dialog.getByLabel("Code")).toHaveValue(A.code);
  await dialog.getByRole("button", { name: "Create client" }).click();
  await expect(admin.getByText("Client created")).toBeVisible();
  await expect(dialog).toHaveCount(0);

  // The new client's drawer opens: read only, with its "Manual and CSV" store.
  const drawer = admin.getByRole("dialog", { name: A.name });
  await expect(drawer).toBeVisible();
  ids.a = new URL(admin.url()).searchParams.get("client") ?? "";
  expect(ids.a).toMatch(/^[0-9a-f-]{36}$/);
  await expect(drawer.getByText(A.code, { exact: true })).toBeVisible();
  await expect(drawer.getByText("Onboarding")).toBeVisible();
  const stores = drawer.getByRole("list", { name: "Stores" });
  await expect(stores.getByRole("listitem")).toHaveCount(1);
  await expect(stores).toContainText("Manual and CSV");
  await expect(stores).toContainText("Active");
  await expect(drawer.getByRole("textbox")).toHaveCount(0);
  await expect(drawer.getByRole("button")).toHaveText(["Close"]);
  await expect(drawer.getByRole("link", { name: "Invite user" })).toBeVisible();
  await admin.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  // The list refreshed: A is the newest row.
  await expect(table.locator("[data-row-id]").first()).toHaveAttribute("data-row-id", ids.a);

  // B: a taken code (any letter case) shows under Code; then the suggestion is used.
  await admin.getByRole("button", { name: "New client" }).click();
  dialog = admin.getByRole("dialog", { name: "New client" });
  await dialog.getByLabel("Name").fill(B.name);
  await expect(dialog.getByLabel("Code")).toHaveValue(B.code);
  await dialog.getByLabel("Code").fill("thra");
  await dialog.getByRole("button", { name: "Create client" }).click();
  await expect(dialog.getByText("This code is already used by another client.")).toBeVisible();
  await expect(dialog.getByLabel("Code")).toHaveAttribute("aria-invalid", "true");
  await dialog.getByLabel("Code").fill(B.code);
  await dialog.getByRole("button", { name: "Create client" }).click();
  await expect(admin.getByRole("dialog", { name: B.name })).toBeVisible();
  ids.b = new URL(admin.url()).searchParams.get("client") ?? "";
  expect(ids.b).toMatch(/^[0-9a-f-]{36}$/);
  expect(ids.b).not.toBe(ids.a);
  await admin.keyboard.press("Escape");

  // A row opens its drawer; a junk id is "not available" without a call.
  await table.locator(`[data-row-id="${ids.a}"]`).click();
  await expect(admin.getByRole("dialog", { name: A.name })).toBeVisible();
  await admin.keyboard.press("Escape");
  await admin.goto("/stores?client=not-a-client");
  await expect(
    admin.getByRole("dialog", { name: "Client" }).getByText("Not available"),
  ).toBeVisible();
});

test("a refused or failed call keeps the form and the drawer honest (AC-8, AC-9)", async () => {
  await admin.goto("/stores");
  await ready(admin);
  expect(await seriousAxe(admin)).toEqual([]);
  await admin.getByRole("button", { name: "New client" }).click();
  const dialog = admin.getByRole("dialog", { name: "New client" });
  await dialog.getByLabel("Name").fill("Stubbed Co");
  expect(await seriousAxe(admin)).toEqual([]);

  // Stubbed answers: each is one the API gives (clients.e2e.test.ts).
  let answer!: (status: number, body: object) => void;
  await admin.route("**/api/v1/clients", async (route) => {
    const { status, body } = await new Promise<{ status: number; body: object }>((resolve) => {
      answer = (s, b) => resolve({ status: s, body: b });
    });
    await route.fulfill({ status, json: body });
  });
  const save = async () => {
    const sent = admin.waitForRequest("**/api/v1/clients");
    await dialog.getByRole("button", { name: "Create client" }).click();
    await sent;
  };

  // While saving, Esc and Cancel do not close the form: the create may still land.
  await save();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await admin.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  const issues = [{ path: "name", code: "too_small" }];
  answer(422, { code: "VALIDATION_FAILED", message: "Invalid", details: { issues } });
  await expect(dialog.getByLabel("Name")).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByLabel("Code")).not.toHaveAttribute("aria-invalid", "true");

  // A refusal that names no field shows on the form, and goes when the person edits.
  await save();
  const noWarehouse = "Set a default warehouse before creating a client";
  answer(409, { code: "DEFAULT_WAREHOUSE_MISSING", message: noWarehouse });
  await expect(dialog.getByText(noWarehouse)).toBeVisible();
  await dialog.getByLabel("Name").fill("Stubbed Two");
  await expect(dialog.getByText(noWarehouse)).toHaveCount(0);
  await admin.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await admin.unroute("**/api/v1/clients");

  // A drawer that fails to load says so, with Retry, and is not "not available".
  await admin.route(`**/api/v1/clients/${ids.a}`, (route) =>
    route.fulfill({ status: 500, json: { code: "HTTP_500", message: "Server error" } }),
  );
  await admin.goto(`/stores?client=${ids.a}`);
  const drawer = admin.getByRole("dialog", { name: "Client" });
  await expect(drawer.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect(drawer.getByText("Not available")).toHaveCount(0);
  await admin.unroute(`**/api/v1/clients/${ids.a}`);
  await drawer.getByRole("button", { name: "Retry" }).click();
  const loaded = admin.getByRole("dialog", { name: A.name });
  await expect(loaded).toBeVisible();

  // Opened again while the API is down: what was loaded stays, with a note and Retry.
  await admin.keyboard.press("Escape");
  await expect(loaded).toHaveCount(0);
  await admin.route(`**/api/v1/clients/${ids.a}`, (route) =>
    route.fulfill({ status: 500, json: { code: "HTTP_500", message: "Server error" } }),
  );
  await admin.getByRole("link", { name: A.name }).click();
  await expect(loaded.getByText("could not be refreshed")).toBeVisible();
  await expect(loaded.getByRole("link", { name: "Invite user" })).toBeVisible();
  await admin.unroute(`**/api/v1/clients/${ids.a}`);
  await loaded.getByRole("button", { name: "Retry" }).click();
  await expect(loaded.getByText("could not be refreshed")).toHaveCount(0);
});

test("the admin invites a client admin for A from its drawer (AC-9)", async () => {
  await admin.goto(`/stores?client=${ids.a}`);
  await ready(admin);
  await admin
    .getByRole("dialog", { name: A.name })
    .getByRole("link", { name: "Invite user" })
    .click();
  await expect(admin).toHaveURL(
    new RegExp(`/users/invites\\?clientId=${ids.a}&role=client_admin$`),
  );
  await ready(admin);
  // A ticked and Client admin chosen; no other client ticked.
  const aBox = admin.getByRole("checkbox", { name: `${A.code} · ${A.name}` });
  await expect(aBox).toBeChecked();
  await expect(admin.getByLabel("Role")).toHaveText("Client admin");
  await expect(admin.getByRole("checkbox", { checked: true })).toHaveCount(1);

  await admin.getByLabel("Email").fill(CLIENT_ADMIN_A);
  await admin.getByLabel("Name").fill("Thread Admin A");
  await admin.getByRole("button", { name: "Send invite" }).click();
  await expect(admin.getByText("Invite sent")).toBeVisible();
});

test("an invite link naming a client outside the options opens the form as usual", async () => {
  await admin.goto(
    `/users/invites?clientId=00000000-0000-4000-8000-000000000000&role=client_admin`,
  );
  await ready(admin);
  await expect(admin.getByRole("checkbox", { name: `${A.code} · ${A.name}` })).toBeVisible();
  await expect(admin.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await expect(admin.getByLabel("Role")).toHaveText("Client viewer");
});

test("the client admin of A sees only A, and B is not available (AC-10, AC-13)", async ({
  page,
}) => {
  await accept(page, CLIENT_ADMIN_A);
  await expect(page).toHaveURL(/\/account\/security$/); // client admins need two factor
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Set up two factor" }).click();
  const secret = (await page.getByTestId("totp-secret").textContent()) ?? "";
  await page.getByLabel("Six digit code").fill(await freshCode(secret));
  await page.getByRole("button", { name: "Turn on two factor" }).click();
  await expect(page.getByText("Two factor is on")).toBeVisible();
  // Then a real sign in, password and code (AC-11: the client user's sign in).
  await dropSession(page);
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(CLIENT_ADMIN_A);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/sign-in\/code$/);
  await page.getByLabel(/Six digit code/).fill(await freshCode(secret));
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await ready(page);
  ids.clientAdmin = String((await getJson(page, "/api/v1/me")).body.id);

  await expect(yourClients(page).getByRole("heading", { name: "Your clients" })).toBeVisible();
  expect(await listedClients(page)).toEqual([A.name]);
  await yourClients(page).locator(`[data-row-id="${ids.a}"]`).click();
  const drawer = page.getByRole("dialog", { name: A.name });
  await expect(drawer.getByRole("list", { name: "Stores" })).toContainText("Manual and CSV");
  // A client admin invites for its own client: the same link and prefill, client roles
  // only. The tick stays between the two client roles.
  await drawer.getByRole("link", { name: "Invite user" }).click();
  await ready(page);
  const own = page.getByRole("checkbox", { name: `${A.code} · ${A.name}` });
  await expect(own).toBeChecked();
  await expect(page.getByRole("checkbox")).toHaveCount(1);
  await expect(page.getByLabel("Role")).toHaveText("Client admin");
  await page.getByLabel("Role").click();
  await expect(page.getByRole("option")).toHaveText(["Client admin", "Client viewer"]);
  await page.getByRole("option", { name: "Client viewer" }).click();
  await expect(page.getByLabel("Role")).toHaveText("Client viewer");
  await expect(own).toBeChecked();

  const list = await getJson(page, "/api/v1/clients");
  expect(list.status).toBe(200);
  expect((list.body.items as { id: string }[]).map((c) => c.id)).toEqual([ids.a]);
  await refusedOutside(page, ids.b);

  // A refused create (wrong role) answers 403 and leaves authz.denied (AC-11).
  const denied = await page.evaluate(async () => {
    const res = await fetch("/api/v1/clients", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Sneaky", code: "SNEAKY" }),
    });
    return { status: res.status, code: ((await res.json()) as { code: string }).code };
  });
  expect(denied).toEqual({ status: 403, code: "FORBIDDEN" });
});

test("a client viewer invited for B sees only B, and A is not available (AC-13)", async ({
  page,
}) => {
  // The drawer's link with the role changed in the URL: still only a prefill.
  await admin.goto(`/users/invites?clientId=${ids.b}&role=client_viewer`);
  await ready(admin);
  await expect(admin.getByRole("checkbox", { name: `${B.code} · ${B.name}` })).toBeChecked();
  await expect(admin.getByRole("checkbox", { checked: true })).toHaveCount(1);
  await expect(admin.getByLabel("Role")).toHaveText("Client viewer");
  await admin.getByLabel("Email").fill(VIEWER_B);
  await admin.getByLabel("Name").fill("Thread Viewer B");
  await admin.getByRole("button", { name: "Send invite" }).click();
  await expect(admin.getByText("Invite sent")).toBeVisible();

  await accept(page, VIEWER_B);
  await expect(page).toHaveURL(/\/$/);
  await ready(page);
  ids.viewer = String((await getJson(page, "/api/v1/me")).body.id);
  expect(await listedClients(page)).toEqual([B.name]);
  // A viewer may not invite: the drawer has no link.
  await yourClients(page).locator(`[data-row-id="${ids.b}"]`).click();
  const drawer = page.getByRole("dialog", { name: B.name });
  await expect(drawer.getByRole("list", { name: "Stores" })).toContainText("Manual and CSV");
  await expect(drawer.getByRole("link", { name: "Invite user" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await refusedOutside(page, ids.a);
});

test("every step left its audit row, with no email, name or code (AC-11)", async () => {
  const res = await getJson(admin, `/api/v1/audit?limit=100&from=${encodeURIComponent(startedAt)}`);
  expect(res.status).toBe(200);
  type Row = {
    action: string;
    actorUserId: string | null;
    clientId: string | null;
    targetId: string | null;
  };
  const rows = res.body.items as Row[];
  const has = (want: Partial<Row>) =>
    rows.filter((r) => Object.entries(want).every(([k, v]) => r[k as keyof Row] === v)).length;

  expect(has({ action: "auth.sign_in", targetId: ids.adminUser })).toBeGreaterThanOrEqual(1);
  for (const id of [ids.a, ids.b]) {
    expect(has({ action: "client.created", targetId: id, clientId: id }), id).toBe(1);
  }
  expect(has({ action: "invite.created", clientId: ids.a })).toBe(1);
  expect(has({ action: "invite.created", clientId: ids.b })).toBe(1);
  for (const user of [ids.clientAdmin, ids.viewer]) {
    expect(has({ action: "invite.accepted", targetId: user }), user).toBe(1);
    expect(has({ action: "user.scopes_changed", targetId: user }), user).toBe(1);
  }
  expect(has({ action: "user.two_factor_enabled", targetId: ids.clientAdmin })).toBe(1);
  expect(has({ action: "auth.sign_in", targetId: ids.clientAdmin })).toBeGreaterThanOrEqual(1);
  expect(has({ action: "authz.denied", actorUserId: ids.clientAdmin })).toBe(1);

  const raw = JSON.stringify(rows);
  for (const secret of [
    CLIENT_ADMIN_A,
    VIEWER_B,
    "Thread Admin A",
    "Thread Viewer B",
    A.name,
    B.name,
    A.code,
    B.code,
  ]) {
    expect(raw, secret).not.toContain(secret);
  }
});
