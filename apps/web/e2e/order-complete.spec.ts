import { readFileSync } from "node:fs";
import { expect, type Page, type Route, test } from "@playwright/test";
import { seriousAxe } from "./axe";
import { acceptInvite, account, signInAs } from "./session";
import { readState } from "./stack";
import { ADMIN, OPERATOR } from "./users";

// Spec 0019, slice 2: an order saved with gaps is completed in its drawer (AC-12 to AC-18). It
// makes its own two clients through the API and leaves the seeded ones alone. Made up people only.
test.describe.configure({ mode: "serial" });

/** Active and shipping only, and active with stock control. */
const A = { id: "", code: "ALDER", name: "Alder Orders", tee: { id: "", code: "ALD-TEE" } };
const B = { id: "", code: "ASPEN", name: "Aspen Orders", tee: { id: "", code: "ASP-TEE" } };
const CLIENT_ADMIN = "alder.admin@example.com";
const PASSWORD = "alder orders long passphrase 4";
/** No other test uses these words, so the API's log can be searched for them. */
const NILS = {
  name: "Nils Harrowgate",
  address1: "9 Pemberwick Lane",
  city: "Portland",
  region: "OR",
};
const PRIVATE = /harrowgate|pemberwick/i;
interface Order {
  id: string;
  number: string;
}

const drawer = (page: Page) => page.locator("[data-slot=detail-drawer]");
const section = (page: Page, name: string) => drawer(page).getByRole("region", { name });
const button = (page: Page, name: string) =>
  drawer(page).getByRole("button", { name, exact: true });
const addressForm = (page: Page) => drawer(page).getByRole("form", { name: "Ship to address" });
const matchForm = (page: Page) => drawer(page).getByRole("form", { name: "Match product" });
const search = (page: Page) => matchForm(page).getByRole("combobox", { name: "Search products" });
const history = (page: Page) => section(page, "History").getByRole("listitem");
const toastOf = (page: Page, text: RegExp | string) =>
  page.locator("[data-sonner-toast]").filter({ hasText: text });

/** A JSON call from the page's own session, as the browser's code would make it. */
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
  expect(res.status, `${method} ${path}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
  return res.body;
}
/** An order with no ZIP and one typed line, or what `over` says. */
async function makeOrder(page: Page, client: typeof A, over: object = {}): Promise<Order> {
  const made = await call(page, "POST", "/api/v1/orders", {
    clientId: client.id,
    shipTo: NILS,
    lines: [{ description: "Blue shirt", quantity: 2 }],
    allowIncomplete: true,
    ...over,
  });
  return made.order as Order;
}
async function openOrder(page: Page, email: string, { id }: { id: string }) {
  await signInAs(page, email);
  await page.goto(`/orders?tab=all&order=${id}`);
  await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
  await expect(history(page).first()).toBeVisible();
}
/** An order of its own for one test, already open. */
async function newOrder(page: Page, over: object = {}, client = A) {
  await signInAs(page, ADMIN);
  if (page.url() === "about:blank") await page.goto("/orders");
  const order = await makeOrder(page, client, over);
  await openOrder(page, ADMIN, order);
  return order;
}

interface Seen {
  key: string | undefined;
  body: unknown;
}
/** Answers each `PUT` with the next of `steps`, and keeps what was sent. */
async function answers(page: Page, ...steps: ((route: Route) => Promise<void>)[]) {
  const seen: Seen[] = [];
  await page.route("**/api/v1/orders/*/**", async (route) => {
    const request = route.request();
    if (request.method() !== "PUT") return route.fallback();
    seen.push({ key: request.headers()["idempotency-key"], body: request.postDataJSON() });
    const step = steps.shift();
    return step ? step(route) : route.continue();
  });
  return seen;
}
/** Saved on the server, and the answer lost on its way. */
const lost = async (route: Route) => {
  await route.fetch();
  await route.abort("connectionreset");
};

test("setup: two clients with a product each, and a client admin", async ({ page, browser }) => {
  await signInAs(page, ADMIN);
  for (const client of [A, B]) {
    const { code, name } = client;
    client.id = String((await call(page, "POST", "/api/v1/clients", { code, name })).id);
    await call(page, "POST", `/api/v1/clients/${client.id}/activate`);
    if (client === A) {
      await call(page, "PATCH", `/api/v1/clients/${client.id}`, { shippingOnly: true });
    }
    const sku = { clientId: client.id, sku: client.tee.code, name: `${name} tee`, weightOz: 5 };
    client.tee.id = String((await call(page, "POST", "/api/v1/skus", sku)).id);
  }
  await call(page, "POST", "/api/v1/invites", {
    name: "Alder Person",
    email: CLIENT_ADMIN,
    role: "client_admin",
    clientIds: [A.id],
  });
  const context = await browser.newContext();
  await acceptInvite(await context.newPage(), CLIENT_ADMIN, PASSWORD, { needsTwoFactor: true });
  await context.close();
});

async function completeAddress(page: Page) {
  await button(page, "Edit address").click();
  await expect(addressForm(page).getByLabel("Name", { exact: true })).toBeFocused();
  await addressForm(page).getByLabel("ZIP").fill("97201");
  await button(page, "Save address").click();
}
async function matchLine(page: Page, client: typeof A) {
  await button(page, "Match product").click();
  await expect(search(page)).toBeFocused();
  await search(page).fill(client.tee.code);
  await matchForm(page).getByRole("option", { name: client.tee.code }).click();
  await expect(matchForm(page)).toContainText(
    `Match "Blue shirt" to ${client.tee.code}, ${client.name} tee?`,
  );
  await expect(matchForm(page)).toContainText("This can't be undone here.");
  await expect(button(page, "Match product")).toBeFocused();
  await button(page, "Match product").click();
}

test("AC-18: an address, then a product, and the order is Ready to ship by itself", async ({
  page,
}) => {
  await signInAs(page, ADMIN);
  await page.goto("/orders");
  const order = await makeOrder(page, A);
  await openOrder(page, ADMIN, order);
  const seen = await answers(page);
  const { address1, city, name } = NILS;
  await button(page, "Edit address").click();
  const form = addressForm(page);
  // Filled with what is stored, and no other opener while it is open.
  await expect(form.getByLabel("Name", { exact: true })).toHaveValue(name);
  await expect(form.getByLabel("Address line 1")).toHaveValue(address1);
  await expect(form.getByLabel("City")).toHaveValue(city);
  await expect(form.getByRole("combobox", { name: "State" })).toContainText("Oregon (OR)");
  await expect(button(page, "Match product")).toHaveCount(0);
  await expect(button(page, "Edit address")).toHaveCount(0);

  await button(page, "Save address").click();
  await expect(form.getByText("ZIP code is missing")).toBeVisible();
  await expect(form.getByLabel("ZIP")).toBeFocused();
  await form.getByLabel("ZIP").fill("9720");
  await button(page, "Save address").click();
  await expect(form.getByText("Enter a 5 digit ZIP, or ZIP+4")).toBeVisible();
  expect(seen).toHaveLength(0);

  await form.getByLabel("ZIP").fill("97201");
  await button(page, "Save address").click();
  await expect(
    toastOf(page, `Address saved. Order ${order.number} still can't ship: Product not matched.`),
  ).toBeVisible();
  await expect(form).toHaveCount(0);
  await expect(section(page, "Ship to")).toContainText("Portland, OR 97201");
  // Spec 0028 AC-9: an address that is complete can be edited too.
  await expect(button(page, "Edit address")).toBeVisible();

  await matchLine(page, A);
  await expect(
    toastOf(page, `Product matched. Order ${order.number} is ready to ship.`),
  ).toBeVisible();
  await expect(section(page, "Items")).toContainText(`Blue shirt${A.tee.code} · ${A.name} tee× 2`);
  await expect(button(page, "Match product")).toHaveCount(0);
  await expect(history(page).filter({ hasText: "Address changed." })).toHaveCount(1);
  await expect(history(page).filter({ hasText: "Order updated." })).toHaveCount(1);
  expect(seen).toHaveLength(2);
  expect(Object.keys(seen[1]!.body as object).sort()).toEqual(["expectedVersion", "skuId"]);

  // The list behind it knows, without a reload.
  const row = page.locator(`[data-row-id="${order.id}"]`);
  await expect(row).toContainText("Ready to ship");
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Ready to ship" }).click();
  await expect(row).toBeVisible();
});

test("AC-18: with stock control the last gap has its stock checked, and the drawer shows the answer", async ({
  page,
}) => {
  await newOrder(page, {}, B);
  await matchLine(page, B);
  await expect(toastOf(page, /still can't ship: Address incomplete/)).toBeVisible();
  await completeAddress(page);
  await expect(
    toastOf(page, /^Address saved\. Order PS-\d{6} is being checked for stock\.$/),
  ).toBeVisible();
  // The worker answers a moment later (spec 0021): the client has none on the shelf. The toast
  // and the open drawer say so by themselves.
  await expect(
    toastOf(page, /^Address saved\. Order PS-\d{6} still can't ship: Not enough stock\.$/),
  ).toBeVisible({ timeout: 30_000 });
  await expect(drawer(page)).toContainText("Can't ship yet: Not enough stock");
  await expect(section(page, "Items")).toContainText("Needs 2, 0 available");
});

test("AC-12: an operator sees no opener; the client's own admin completes its order", async ({
  page,
}) => {
  const order = await newOrder(page);
  await openOrder(page, OPERATOR, order);
  await expect(section(page, "Ship to")).toContainText("ZIP code is missing");
  for (const name of ["Edit address", "Match product"]) {
    await expect(button(page, name)).toHaveCount(0);
  }
  await openOrder(page, CLIENT_ADMIN, order);
  await completeAddress(page);
  await expect(toastOf(page, "Address saved.")).toBeVisible();
  await matchLine(page, A);
  await expect(toastOf(page, "is ready to ship.")).toBeVisible();
});

test("AC-12, AC-14: no address at all, a product already on the order, and one that is nowhere", async ({
  page,
}) => {
  await newOrder(page, {
    shipTo: {},
    lines: [
      { skuId: A.tee.id, quantity: 1 },
      { description: "Blue shirt", quantity: 1 },
    ],
  });
  await expect(button(page, "Edit address")).toBeVisible();
  await button(page, "Match product").click();
  const taken = matchForm(page).getByRole("option", { name: A.tee.code });
  await expect(taken).toContainText("Already on this order");
  await expect(taken).toBeDisabled();
  await search(page).fill("no such thing");
  await expect(matchForm(page)).toContainText(
    "Not in the catalog yet? Add the product under Inventory first.",
  );
  await expect(matchForm(page).getByRole("option")).toHaveCount(0);
  await expect(button(page, "Match product")).toHaveCount(0);
  await button(page, "Cancel").click();
  await expect(button(page, "Match product")).toBeFocused();
});

test("AC-15: a lost answer leaves only Check again, with the same key and body", async ({
  page,
}) => {
  await newOrder(page);
  const seen = await answers(page, lost);
  await completeAddress(page);
  const again = button(page, "Check again");
  await expect(addressForm(page).getByRole("alert")).toContainText("The address may not be saved.");
  await expect(again).toBeFocused();
  await expect(button(page, "Cancel")).toHaveCount(0);
  await expect(button(page, "Save address")).toHaveCount(0);
  expect(seen).toHaveLength(1);
  // It lives with the order: closed and opened again, it is as it was.
  await page.keyboard.press("Escape");
  await expect(drawer(page)).toHaveCount(0);
  await expect(toastOf(page, "Open the order again and choose Check again.")).toBeVisible();
  await page.locator("[data-row-id]").first().getByRole("link").click();
  await again.click();
  await expect(toastOf(page, /^Address saved\./)).toBeVisible();
  expect(seen[1]).toEqual(seen[0]);
  await expect(history(page).filter({ hasText: "Address changed." })).toHaveCount(1);
});

test("AC-15: while a save runs nothing can be typed or closed, and one is sent", async ({
  page,
}) => {
  await newOrder(page);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const seen = await answers(page, async (route) => {
    await held;
    await route.continue();
  });
  await completeAddress(page);
  await expect(addressForm(page).locator("[inert]")).toHaveCount(1);
  await expect(button(page, "Cancel")).toBeDisabled();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(drawer(page)).toBeVisible();
  release();
  await expect(toastOf(page, /^Address saved\./)).toBeVisible();
  expect(seen).toHaveLength(1);
});

test("AC-15: an order that changed meanwhile keeps the form, or closes it when nothing is left", async ({
  page,
}) => {
  const { id } = await newOrder(page);
  await button(page, "Edit address").click();
  await addressForm(page).getByLabel("City").fill("Salem");
  // A colleague matches the line: the address is still open, so what was typed stays.
  const order = await call(page, "GET", `/api/v1/orders/${id}`);
  const line = (order.lines as { id: string }[])[0]!;
  await call(page, "PUT", `/api/v1/orders/${id}/lines/${line.id}/sku`, {
    expectedVersion: order.orderVersion,
    skuId: A.tee.id,
  });
  await addressForm(page).getByLabel("ZIP").fill("97301");
  await button(page, "Save address").click();
  await expect(addressForm(page).getByRole("alert")).toHaveText(
    "This order changed. Check it and save again.",
  );
  await expect(addressForm(page).getByLabel("City")).toHaveValue("Salem");

  // Then the address too: what was typed stays, and saving it would replace theirs (spec 0028).
  const now = await call(page, "GET", `/api/v1/orders/${id}`);
  await call(page, "PUT", `/api/v1/orders/${id}/ship-to`, {
    expectedVersion: now.orderVersion,
    shipTo: { ...NILS, postalCode: "97201" },
  });
  await button(page, "Save address").click();
  await expect(addressForm(page).getByRole("alert")).toHaveText(
    "Someone else changed this address meanwhile. Save again to replace it, or cancel to keep theirs.",
  );
  await expect(addressForm(page).getByLabel("City")).toHaveValue("Salem");

  // And then the order is cancelled: nothing is left to do here.
  const { orderVersion } = await call(page, "GET", `/api/v1/orders/${id}`);
  await call(page, "POST", `/api/v1/orders/${id}/cancel`, {
    expectedVersion: orderVersion,
    reason: "Cancelled for a test.",
  });
  await button(page, "Save address").click();
  await expect(
    toastOf(page, "This order was changed by someone else. Nothing was saved."),
  ).toBeVisible();
  await expect(addressForm(page)).toHaveCount(0);
  await expect(section(page, "Ship to")).toContainText("Portland, OR 97201");
});

test("AC-15: a refused product leads back to the search; an ended session keeps what was typed", async ({
  page,
}) => {
  await newOrder(page);
  await answers(page, (route) =>
    route.fulfill({
      status: 422,
      json: {
        code: "VALIDATION_FAILED",
        message: "Refused for a test.",
        details: { issues: [{ path: "skuId", code: "sku_not_active" }] },
      },
    }),
  );
  await matchLine(page, A);
  await expect(matchForm(page).getByRole("alert")).toHaveText(
    "This product can't be used. Pick another.",
  );
  await expect(search(page)).toHaveValue(A.tee.code);
  await button(page, "Cancel").click();

  await button(page, "Edit address").click();
  await addressForm(page).getByLabel("ZIP").fill("97201");
  await page.context().clearCookies();
  await button(page, "Save address").click();
  await expect(addressForm(page).getByRole("alert")).toContainText("Your session has ended");
  await page.waitForTimeout(1_000);
  await expect(addressForm(page).getByLabel("ZIP")).toHaveValue("97201");
  await page.context().addCookies(account(ADMIN).cookies);
  await button(page, "Save address").click();
  await expect(toastOf(page, /^Address saved\./)).toBeVisible();
});

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 390]) {
    test(`AC-18: both forms, ${theme} at ${width} px: no serious axe issue`, async ({
      page,
    }, testInfo) => {
      const dir = process.env.E2E_SCREENSHOT_DIR ?? testInfo.outputPath();
      const check = async (name: string) => {
        expect(await seriousAxe(page), name).toEqual([]);
        expect(await drawer(page).evaluate((el) => el.scrollWidth <= el.clientWidth), name).toBe(
          true,
        );
        await page.screenshot({
          path: `${dir}/complete-${name}-${width}-${theme}.png`,
          animations: "disabled",
        });
      };
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript((t) => window.localStorage.setItem("theme", t), theme);
      await newOrder(page);
      await check("openers");
      await button(page, "Edit address").click();
      await button(page, "Save address").click();
      await check("address");
      await button(page, "Cancel").click();
      await button(page, "Match product").click();
      await expect(matchForm(page).getByRole("option")).toHaveCount(1);
      await check("search");
      await matchForm(page).getByRole("option").click();
      await expect(button(page, "Back")).toBeVisible();
      await check("confirm");
      await button(page, "Back").click();
      await expect(search(page)).toBeFocused();
    });
  }
}

test("AC-10: the API's log holds no detail of a customer", () => {
  expect(readFileSync(readState().apiLog, "utf8")).not.toMatch(PRIVATE);
});
