import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { Client } from "pg";
import { seriousAxe } from "./axe";
import { acceptInvite, signInAs } from "./session";
import { readState } from "./stack";
import { ADMIN } from "./users";

// Spec 0020, slices 1 and 3: the four tabs, the filters and the search of the Orders queue. It
// makes its own two clients through the API and leaves the seeded ones alone. Made up people only.
test.describe.configure({ mode: "serial" });

const A = { id: "", code: "QCEDAR", name: "Cedar Queue" };
const B = { id: "", code: "QBIRCH", name: "Birch Queue" };
const FINANCE = "queue.finance@example.com";
const PASSWORD = "cedar queue long passphrase 5";
/** Client A's products. */
const TEE = { id: "", code: "CED-TEE", name: "Cedar tee" };
const MUG = { id: "", code: "CED-MUG", name: "Cedar mug" };
/** No other test uses these words, so a URL and the API's log can be searched for them. */
const OTTILIE = {
  name: "Ottilie Vandermeer",
  address1: "12 Example Way",
  city: "Tucson",
  region: "AZ",
  postalCode: "85701",
  email: "ottilie@example.com",
};
const PRIVATE = /ottilie|vandermeer/i;
interface Order {
  id: string;
  number: string;
}
const NONE: Order = { id: "", number: "" };
/** Client A's: placed 200 days ago, placed now with a mug, and one that can't ship; and one of B. */
const made = { old: NONE, mug: NONE, waiting: NONE, other: NONE };

async function sql(text: string, params: unknown[]) {
  const { baseUrl, dbName } = readState();
  const url = new URL(baseUrl);
  url.pathname = `/${dbName}`;
  const db = new Client({ connectionString: url.toString() });
  await db.connect();
  try {
    await db.query(text, params);
  } finally {
    await db.end();
  }
}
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

const table = (page: Page) => page.locator("[data-slot=data-table]");
const rows = (page: Page) =>
  page.locator("[data-row-id]").evaluateAll((all) => all.map((row) => row.dataset.rowId));
/** The list shows exactly these orders, in this order. */
const lists = (page: Page, ...orders: Order[]) =>
  expect.poll(() => rows(page)).toEqual(orders.map(({ id }) => id));
const tabs = (page: Page) => page.getByRole("navigation", { name: "Order lists" });
const tab = (page: Page, name: string) => tabs(page).getByRole("link", { name });
const searchField = (page: Page) => page.getByRole("searchbox", { name: "Search", exact: true });
const more = (page: Page) => page.getByRole("button", { name: /^More filters/ });
const moreFilters = (page: Page) => page.getByRole("dialog", { name: "More filters" });
const clearAll = (page: Page) =>
  page.getByRole("group", { name: "Filters" }).getByRole("button", { name: "Clear all" });
const query = (page: Page) => Object.fromEntries(new URL(page.url()).searchParams);

/** Opens the queue as this person, the sidebar on `client` or on all of them. */
async function open(page: Page, email: string, path = "/orders", client: typeof A | null = A) {
  await signInAs(page, email);
  await page
    .context()
    .addCookies([{ name: "pns_client", value: client?.id ?? "", url: new URL(page.url()).origin }]);
  await page.goto(path);
  await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
}
async function pickClient(page: Page, name: string) {
  await page.locator("[data-slot=sidebar] [data-slot=client-switcher]").click();
  await page.getByRole("menuitem", { name }).click();
}

test("setup: two clients, their orders, and a finance user", async ({ page, browser }) => {
  await signInAs(page, ADMIN);
  for (const client of [A, B]) {
    const { code, name } = client;
    client.id = String((await call(page, "POST", "/api/v1/clients", { code, name })).id);
    await call(page, "POST", `/api/v1/clients/${client.id}/activate`);
    await call(page, "PATCH", `/api/v1/clients/${client.id}`, { shippingOnly: true });
  }
  const product = async ({ code, name }: typeof TEE, client = A) => {
    const sku = { clientId: client.id, sku: code, name, weightOz: 5 };
    return String((await call(page, "POST", "/api/v1/skus", sku)).id);
  };
  TEE.id = await product(TEE);
  MUG.id = await product(MUG);
  const birch = await product({ id: "", code: "BIR-TEE", name: "Birch tee" }, B);
  const order = async (clientId: string, skuIds: string[], shipTo: object = OTTILIE) => {
    const body = {
      clientId,
      shipTo,
      lines: skuIds.map((skuId) => ({ skuId, quantity: 1 })),
      allowIncomplete: true,
    };
    return (await call(page, "POST", "/api/v1/orders", body)).order as Order;
  };
  // Made first and placed last, so the order of the list comes from the time alone.
  made.mug = await order(A.id, [TEE.id, MUG.id], { ...OTTILIE, name: "Bram Example" });
  made.old = await order(A.id, [TEE.id]);
  await sql("update orders set placed_at = now() - interval '200 days' where id = $1", [
    made.old.id,
  ]);
  const { postalCode: _, ...noZip } = OTTILIE;
  made.waiting = await order(A.id, [TEE.id], noZip);
  made.other = await order(B.id, [birch]);

  await call(page, "POST", "/api/v1/invites", {
    name: "Queue Finance",
    email: FINANCE,
    role: "finance",
  });
  const context = await browser.newContext();
  await acceptInvite(await context.newPage(), FINANCE, PASSWORD, { needsTwoFactor: true });
  await context.close();
});

test("AC-3, AC-5: four tabs, the oldest first on Ready to ship, and its count", async ({
  page,
}) => {
  await open(page, ADMIN);
  await lists(page, made.old, made.mug);
  await expect(tabs(page).getByRole("link")).toHaveText([
    "Ready to ship2",
    "On hold0",
    "Shipped",
    "All orders",
  ]);
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await tab(page, "On hold").click();
  await expect(table(page)).toContainText(`No orders are on hold for ${A.name}`);
  await tab(page, "Shipped").click();
  await expect(table(page)).toContainText("No shipped orders yet");
  await tab(page, "All orders").click();
  await lists(page, made.waiting, made.mug, made.old);
  await expect(page.getByRole("checkbox")).toHaveCount(0);
});

test("AC-9, AC-10: each filter narrows the list, shows in the URL and survives a reload", async ({
  page,
}) => {
  await open(page, ADMIN, "/orders", null);
  const store = page.getByRole("combobox", { name: "Store" });
  await expect(store).toHaveText("All stores");
  await store.click();
  // With several clients in the list a store says whose it is.
  await page.getByPlaceholder("Search stores…").fill(A.name);
  await page.getByRole("option", { name: `${A.name} · Manual and CSV` }).click();
  await lists(page, made.old, made.mug);
  expect(Object.keys(query(page))).toEqual(["store"]);
  await page.reload();
  await lists(page, made.old, made.mug);
  await expect(store).toHaveText(`${A.name} · Manual and CSV`);

  // No client is picked, so there is no catalog to choose from.
  await more(page).click();
  const product = moreFilters(page).getByRole("combobox", { name: "Product" });
  await expect(product).toHaveText("Pick a client in the sidebar first");
  await expect(product).toBeDisabled();
  await page.keyboard.press("Escape");

  await pickClient(page, A.name);
  await expect(store).toHaveText("Manual and CSV");
  await page.getByRole("radio", { name: "Today" }).click();
  await lists(page, made.mug);
  expect(query(page)).toMatchObject({ range: "today" });
  await page.reload();
  await lists(page, made.mug);
  await expect(page.getByRole("radio", { name: "Today" })).toBeChecked();
  await page.getByRole("radio", { name: "Lifetime" }).click();
  await lists(page, made.old, made.mug);

  await more(page).click();
  await product.click();
  await page.getByRole("combobox", { name: "Search products" }).fill(MUG.code);
  await page.getByRole("option", { name: MUG.code }).click();
  await lists(page, made.mug);
  await expect(product).toHaveText(`${MUG.code} · ${MUG.name}`);
  await page.keyboard.press("Escape");
  await expect(more(page)).toHaveAccessibleName(/1 active$/);

  // A tab keeps the filters, and All orders has one more.
  await tab(page, "All orders").click();
  await lists(page, made.mug);
  await more(page).click();
  await expect(moreFilters(page).getByRole("checkbox")).toHaveCount(10);
  await moreFilters(page).getByRole("button", { name: "Show all products" }).click();
  await moreFilters(page).getByRole("checkbox", { name: "New" }).click();
  await lists(page, made.waiting);
  await moreFilters(page).getByRole("checkbox", { name: "Ready to ship" }).click();
  await lists(page, made.waiting, made.mug, made.old);
  await moreFilters(page).getByRole("checkbox", { name: "New" }).click();
  await lists(page, made.mug, made.old);
  expect(query(page)).toMatchObject({ tab: "all", status: "READY_TO_SHIP" });
  await page.reload();
  await lists(page, made.mug, made.old);

  await clearAll(page).click();
  await lists(page, made.waiting, made.mug, made.old);
  expect(query(page)).toEqual({ tab: "all" });
  await expect(clearAll(page)).toHaveCount(0);

  // A changed filter is no step of its own: Back leads to the tab before.
  await page.getByRole("radio", { name: "Today" }).click();
  await page.getByRole("radio", { name: "Week" }).click();
  await expect.poll(() => query(page)).toEqual({ tab: "all", range: "week" });
  await page.goBack();
  await expect.poll(() => query(page).tab).toBeUndefined();
});

test("AC-10: a store and a product of another client are dropped with the pick", async ({
  page,
}) => {
  await open(page, ADMIN, `/orders?tab=all&range=month&sku=${MUG.id}`);
  await lists(page, made.mug);
  const store = page.getByRole("combobox", { name: "Store" });
  await store.click();
  await page.getByRole("option", { name: "Manual and CSV" }).click();
  await expect.poll(() => Object.keys(query(page))).toEqual(["tab", "store", "range", "sku"]);
  await pickClient(page, B.name);
  await lists(page, made.other);
  expect(query(page)).toEqual({ tab: "all", range: "month" });

  // Nor does a link with values that nobody knows fail.
  await page.goto(`/orders?tab=all&store=${crypto.randomUUID()}&range=year&status=PAID&sku=1`);
  await lists(page, made.other);
  await expect.poll(() => query(page).store).toBeUndefined();
});

test("AC-13, AC-15: a search finds whole words, and its words show in no URL", async ({ page }) => {
  const urls: string[] = [];
  page.on("request", (request) => urls.push(request.url()));
  await open(page, ADMIN);
  await lists(page, made.old, made.mug);
  await expect(searchField(page)).toHaveAttribute(
    "placeholder",
    "Order number, name, email, phone, ZIP or city",
  );
  await searchField(page).fill("vandermeer");
  await lists(page, made.old);
  expect(query(page)).toEqual({});

  // A part of a word finds nothing, and the page says why.
  await searchField(page).fill("vander");
  await expect(table(page)).toContainText("No orders found");
  await expect(table(page)).toContainText("It can't find part of a word.");
  await searchField(page).fill("one two three four five six seven eight nine");
  await expect(table(page)).toContainText("up to 8 words");

  // An order that is not Ready to ship is found on All orders, with the same words.
  await searchField(page).fill(made.waiting.number);
  await searchField(page).press("Enter");
  await expect(table(page)).toContainText("No orders found");
  await table(page).getByRole("link", { name: "Search all orders" }).click();
  await lists(page, made.waiting);
  await expect(searchField(page)).toHaveValue(made.waiting.number);
  expect(query(page)).toEqual({ tab: "all" });

  // The words stay over a tab, and Clear all takes them away.
  await searchField(page).fill("ottilie@example.com");
  await lists(page, made.waiting, made.mug, made.old);
  await tab(page, "Ready to ship").click();
  await lists(page, made.old, made.mug);
  await expect(searchField(page)).toHaveValue("ottilie@example.com");
  await searchField(page).fill("ottilie nobody");
  await expect(table(page)).toContainText("No orders found");
  await table(page).getByRole("button", { name: "Clear all" }).click();
  await lists(page, made.old, made.mug);
  await expect(searchField(page)).toHaveValue("");

  // In the page's memory only: nothing stored, and gone after a reload.
  await searchField(page).fill("vandermeer");
  await lists(page, made.old);
  const stored = await page.evaluate(() =>
    JSON.stringify([
      Object.entries(window.localStorage),
      Object.entries(window.sessionStorage),
      document.cookie,
      window.history.state,
    ]),
  );
  expect(stored).not.toMatch(PRIVATE);
  await page.reload();
  await lists(page, made.old, made.mug);
  await expect(searchField(page)).toHaveValue("");
  expect(urls.filter((url) => PRIVATE.test(url))).toEqual([]);
});

test("AC-13: finance finds an order by its number and by nothing else", async ({ page }) => {
  await open(page, FINANCE, "/orders?tab=all");
  await lists(page, made.waiting, made.mug, made.old);
  await expect(searchField(page)).toHaveAttribute("placeholder", "Order number");
  for (const text of ["vandermeer", "ottilie@example.com", "85701", "Tucson"]) {
    await searchField(page).fill(text);
    await expect(table(page), text).toContainText("Search finds a whole order number.");
    expect(await rows(page), text).toEqual([]);
  }
  await searchField(page).fill(made.old.number);
  await lists(page, made.old);
  await expect(table(page)).not.toContainText("Vandermeer");
});

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 768, 390]) {
    test(`AC-23: ${theme} at ${width} px: no serious axe issue, nothing cut off`, async ({
      page,
    }, testInfo) => {
      const dir = process.env.E2E_SCREENSHOT_DIR ?? testInfo.outputPath();
      const check = async (name: string) => {
        expect(await seriousAxe(page), name).toEqual([]);
        const fits = () => document.documentElement.scrollWidth <= window.innerWidth;
        expect(await page.evaluate(fits), name).toBe(true);
        await page.screenshot({
          path: `${dir}/queue-${name}-${width}-${theme}.png`,
          animations: "disabled",
        });
      };
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript((t) => window.localStorage.setItem("theme", t), theme);
      await open(page, ADMIN);
      await lists(page, made.old, made.mug);
      await check("ready");
      if (width === 390) {
        const box = await searchField(page).boundingBox();
        expect(box!.width).toBeGreaterThan(300);
      }
      await page.goto(`/orders?tab=all&range=quarter&sku=${MUG.id}`);
      await lists(page, made.mug);
      await more(page).click();
      await expect(moreFilters(page)).toContainText(MUG.code);
      await check("more");
      await page.keyboard.press("Escape");
      await searchField(page).fill("vander");
      await expect(table(page)).toContainText("No orders found");
      await check("none");
      await page.goto("/orders?tab=hold");
      await expect(table(page)).toContainText("No orders are on hold");
      await check("hold");
    });
  }
}

test("AC-13: the API's log holds no word of a search", () => {
  expect(readFileSync(readState().apiLog, "utf8")).not.toMatch(PRIVATE);
});
