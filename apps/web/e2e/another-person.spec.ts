import { expect, test, type Page, type Route } from "@playwright/test";
import { Client } from "pg";
import { acceptInvite, account, invite, signInAs, submitSignIn } from "./session";
import { readState } from "./stack";
import { ADMIN } from "./users";

// A shared warehouse computer: someone else signs in from another tab, and this tab still has
// the first person's page. All tabs share one session cookie, so whatever this tab sends from
// then on is sent as the second person. It must start afresh instead: nothing the first person
// loaded or typed is shown to the second, or saved in their name. The same person signing in
// again keeps everything. Made up people and a made up client only.
const FIRST = "willow.supervisor@example.com";
const SECOND = ADMIN;
const PASSWORD = "willow supervisor passphrase 6";
const WILLOW = { id: "", code: "WILLOW", name: "Willow Goods" };
const order = { id: "" };
/** Words no other test uses, so the page and the database can be searched for them. */
const TYPED = "Thistlewhisk";

async function sql(text: string, params: string[] = []) {
  const { baseUrl, dbName } = readState();
  const url = new URL(baseUrl);
  url.pathname = `/${dbName}`;
  const db = new Client({ connectionString: url.toString() });
  await db.connect();
  try {
    return (await db.query<Record<string, string>>(text, params)).rows;
  } finally {
    await db.end();
  }
}
const count = async (from: string) =>
  Number((await sql(`select count(*) as n from ${from} where client_id = $1`, [WILLOW.id]))[0]!.n);
const authorsOf = async () =>
  (
    await sql(
      "select u.email from order_notes n join users u on u.id = n.author_user_id where n.client_id = $1",
      [WILLOW.id],
    )
  ).map((r) => r.email);

async function call(page: Page, method: string, path: string, body?: object) {
  const res = await page.evaluate(
    async ([m, p, b]) => {
      const r = await fetch(p, {
        method: m,
        headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: b,
      });
      return { status: r.status, body: (await r.json()) as Record<string, unknown> };
    },
    [method, path, body ? JSON.stringify(body) : null] as const,
  );
  expect(res.status, `${method} ${path}`).toBeLessThan(300);
  return res.body;
}

/** What signing in in another tab does to this one: the shared cookie is someone else's. */
async function signsInElsewhere(page: Page, email: string) {
  await page.context().clearCookies();
  await page.context().addCookies(account(email).cookies);
}
/** The person comes back to this tab. */
const comeBack = {
  "comes back to the window": (page: Page) =>
    page.evaluate(() => window.dispatchEvent(new Event("focus"))),
  "comes back to the tab": (page: Page) =>
    page.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))),
} as const;

/** Marks this load of the page, so that a new one can be told from it. */
const mark = (page: Page) => page.evaluate(() => void Object.assign(window, { firstLoad: true }));
const isFirstLoad = (page: Page) =>
  page.evaluate(() => "firstLoad" in window).catch(() => true /* it is just loading */);
const SAYS = "Someone else signed in on this computer, so this page was reloaded.";
/** The page was loaded again, for the second person, with nothing of the first one's. */
async function startsAfresh(page: Page, now = "Owner", path = "/orders") {
  await expect.poll(() => isFirstLoad(page)).toBe(false);
  await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
  await expect(page.getByRole("button", { name: /^Account menu/ })).toContainText(now);
  // It says why, and names nobody.
  await expect(page.locator("[data-sonner-toast]")).toHaveText(SAYS);
  // What was typed or picked can be in the address too.
  expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(path);
  const fields = await page
    .locator("input, textarea")
    .evaluateAll((all) => all.map((f) => (f as HTMLInputElement).value).join());
  expect(fields).not.toContain(TYPED);
  // Once: it does not load again by itself, and the next load says nothing.
  await mark(page);
  await comeBack["comes back to the window"](page);
  await page.waitForTimeout(500);
  expect(await isFirstLoad(page)).toBe(true);
  await page.reload();
  await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
  await page.waitForTimeout(500);
  await expect(page.getByText(SAYS)).toHaveCount(0);
}
/** The order opened by the person who is signed in now: no form of anyone else is in it. */
async function noNoteForm(page: Page) {
  await page.goto(`/orders?tab=all&order=${order.id}`);
  await expect(page.getByRole("button", { name: "Add note" })).toBeVisible();
  await expect(noteForm(page)).toHaveCount(0);
}

const orderForm = (page: Page) => page.getByRole("dialog", { name: "New order" });
const noteForm = (page: Page) => page.getByRole("form", { name: "Add a note" });
const noteText = (page: Page) => noteForm(page).getByRole("textbox", { name: "Note" });

async function open(page: Page, path: string) {
  await page.goto(path);
  await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
  await mark(page);
}
/** A whole order that can be saved as it is, but for its gaps. */
async function typeOrder(page: Page) {
  await open(page, "/orders?tab=all");
  await page.getByRole("button", { name: "New order" }).click();
  const form = orderForm(page);
  await form.getByRole("combobox", { name: "Client" }).click();
  await page.getByRole("combobox", { name: "Search clients" }).fill(WILLOW.name);
  await page.getByRole("option", { name: WILLOW.name }).click();
  await form.getByRole("button", { name: "Add product" }).click();
  await page.getByRole("combobox", { name: "Search products" }).fill(TYPED);
  await page.getByRole("option", { name: `Use “${TYPED}” as a description` }).click();
  await form.getByLabel("Name", { exact: true }).fill(TYPED);
}
async function saveOrder(page: Page) {
  await orderForm(page).getByRole("button", { name: "Create order" }).click();
  // Its gaps are asked about first.
  await orderForm(page).getByRole("button", { name: "Save anyway" }).click();
}
async function typeNote(page: Page) {
  await open(page, `/orders?tab=all&order=${order.id}`);
  await page.getByRole("button", { name: "Add note" }).click();
  await noteText(page).fill(TYPED);
}
const NOTES = "**/api/v1/orders/*/notes";
/** The note is saved, and its answer never comes. */
async function leaveNoteUnclear(page: Page) {
  await typeNote(page);
  await page.route(NOTES, async (route: Route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch();
    await route.abort("connectionreset");
  });
  await noteForm(page).getByRole("button", { name: "Add note" }).click();
  await expect(noteForm(page).getByRole("button", { name: "Check again" })).toBeVisible();
  await page.unroute(NOTES);
}

/** From the database, so each test stands by itself after the setup. */
test.beforeEach(async () => {
  const [row] = await sql(
    `select c.id, o.id as first from clients c join orders o on o.client_id = c.id
      where c.code = $1 order by o.created_at limit 1`,
    [WILLOW.code],
  );
  WILLOW.id = row?.id ?? "";
  order.id = row?.first ?? "";
});

test("setup: a supervisor, and a client with an order", async ({ page, browser }) => {
  await signInAs(page, ADMIN);
  const { code, name } = WILLOW;
  WILLOW.id = String((await call(page, "POST", "/api/v1/clients", { code, name })).id);
  await call(page, "POST", `/api/v1/clients/${WILLOW.id}/activate`);
  const made = await call(page, "POST", "/api/v1/orders", {
    clientId: WILLOW.id,
    shipTo: {},
    lines: [{ description: "Willow basket", quantity: 1 }],
    allowIncomplete: true,
  });
  order.id = (made.order as { id: string }).id;
  await invite(page, { email: FIRST, name: "Willow Supervisor", role: "supervisor" });
  const context = await browser.newContext();
  await acceptInvite(await context.newPage(), FIRST, PASSWORD);
  await context.close();
});

for (const [how, back] of Object.entries(comeBack)) {
  for (const [what, prepare] of [
    ["order form", typeOrder],
    ["note draft", typeNote],
  ] as const) {
    test(`someone else signed in, and ${how}: the ${what} is gone`, async ({ page }) => {
      await signInAs(page, FIRST);
      await prepare(page);
      await signsInElsewhere(page, SECOND);
      await back(page);
      await startsAfresh(page);
    });
  }
}

test("someone else signs in on a second tab, for real: an unclear note is not theirs to check", async ({
  page,
}) => {
  await signInAs(page, FIRST);
  await leaveNoteUnclear(page);
  const before = await authorsOf();
  // Two real sessions of one browser, the second made by the sign in page itself.
  const tab = await page.context().newPage();
  await tab.goto("/sign-in");
  await submitSignIn(tab, SECOND);
  await comeBack["comes back to the window"](page);
  await startsAfresh(page);
  await noNoteForm(page);
  expect(await authorsOf()).toEqual(before);
});

test("the other way round, and from a list with a search", async ({ page }) => {
  await signInAs(page, SECOND);
  await open(page, `/stores?q=${TYPED}`);
  await signsInElsewhere(page, FIRST);
  await comeBack["comes back to the tab"](page);
  // Not a page for a supervisor: it says so, and still why it was loaded again.
  await startsAfresh(page, "Willow Supervisor", "/stores");
});

// Nobody left the window: the second person signed in a moment ago, and the press comes first.
test.describe("a write that would go out as someone else", () => {
  test("an order is not made", async ({ page }) => {
    const before = await count("orders");
    await signInAs(page, FIRST);
    await typeOrder(page);
    await signsInElsewhere(page, SECOND);
    await saveOrder(page);
    await startsAfresh(page);
    expect(await count("orders")).toBe(before);
  });

  test("a note is not added", async ({ page }) => {
    const before = await count("order_notes");
    await signInAs(page, FIRST);
    await typeNote(page);
    await signsInElsewhere(page, SECOND);
    await noteForm(page).getByRole("button", { name: "Add note" }).click();
    await startsAfresh(page);
    await noNoteForm(page);
    expect(await count("order_notes")).toBe(before);
  });

  test("a note with no clear answer is not asked about", async ({ page }) => {
    await signInAs(page, FIRST);
    await leaveNoteUnclear(page);
    const authors = await authorsOf();
    await signsInElsewhere(page, SECOND);
    await noteForm(page).getByRole("button", { name: "Check again" }).click();
    await startsAfresh(page);
    await noNoteForm(page);
    expect(await authorsOf()).toEqual(authors);
  });

  test("a read shows nothing of the second person in the first one's page", async ({ page }) => {
    await signInAs(page, FIRST);
    await open(page, "/orders?tab=all");
    await expect(page.locator(`[data-row-id="${order.id}"]`)).toBeVisible();
    await signsInElsewhere(page, SECOND);
    const answer = page.waitForResponse(`**/api/v1/orders/${order.id}`);
    await page.locator(`[data-row-id="${order.id}"]`).getByRole("link").click();
    expect((await answer).status()).toBe(409);
    await startsAfresh(page);
  });

  test("a sign out does not end the second person's session", async ({ page }) => {
    await signInAs(page, FIRST);
    await open(page, "/orders?tab=all");
    // Everything is loaded, so that the sign out is the first to notice.
    await expect(page.locator(`[data-row-id="${order.id}"]`)).toBeVisible();
    await page.getByRole("button", { name: /^Account menu/ }).click();
    await signsInElsewhere(page, SECOND);
    let ended = 0;
    page.on("request", (r) => void (r.url().endsWith("/sign-out") && ended++));
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await startsAfresh(page);
    expect(ended).toBe(0);
    expect((await page.request.get("/api/v1/me")).status()).toBe(200);
  });
});

test.describe("the same person signs in again", () => {
  for (const [how, back] of Object.entries(comeBack)) {
    test(`and ${how}: the order form is as it was, and saves`, async ({ page }) => {
      const before = await count("orders");
      await signInAs(page, FIRST);
      await typeOrder(page);
      await signsInElsewhere(page, FIRST);
      const asked = page.waitForResponse("**/api/v1/me");
      await back(page);
      await asked;
      await expect(orderForm(page).getByLabel("Name", { exact: true })).toHaveValue(TYPED);
      expect(await isFirstLoad(page)).toBe(true);
      await saveOrder(page);
      await expect(orderForm(page)).toHaveCount(0);
      expect(await count("orders")).toBe(before + 1);
    });
  }

  test("a note draft, and one with no clear answer, go on", async ({ page }) => {
    await signInAs(page, FIRST);
    await leaveNoteUnclear(page);
    await signsInElsewhere(page, FIRST);
    const asked = page.waitForResponse("**/api/v1/me");
    await comeBack["comes back to the window"](page);
    await asked;
    await expect(noteText(page)).toHaveValue(TYPED);
    await noteForm(page).getByRole("button", { name: "Check again" }).click();
    await expect(page.getByText("Note added", { exact: true })).toBeVisible();
    expect(new Set(await authorsOf())).toEqual(new Set([FIRST]));
    expect(await isFirstLoad(page)).toBe(true);
  });

  test("a session that has ended leaves the form alone", async ({ page }) => {
    await signInAs(page, FIRST);
    await typeOrder(page);
    await page.context().clearCookies();
    const asked = page.waitForResponse("**/api/v1/me");
    await comeBack["comes back to the window"](page);
    expect((await asked).status()).toBe(401);
    await expect(orderForm(page).getByLabel("Name", { exact: true })).toHaveValue(TYPED);
    expect(await isFirstLoad(page)).toBe(true);
  });
});
