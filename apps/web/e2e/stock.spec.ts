import { expect, test, type Page, type Request } from "@playwright/test";
import { seriousAxe } from "./axe";
import { signInAs } from "./session";
import { ADMIN, CLIENT_ADMIN, OPERATOR } from "./users";

// Spec 0017 AC-21 and AC-22, stock in a real browser: the operator counts products of client A
// on the opening stock page and everyone sees the numbers on the Stock tab. Made up products
// only; neither client's mode changes.
test.describe.configure({ mode: "serial" });

const A = "Acme Tees";
const B = "Bolt Goods";
/** Every product here has this in its code, so a search finds these and no other spec's. */
const PREFIX = "STK";
const ids: Record<string, string> = {};

const POST = "**/api/v1/stock/opening";
const UNCOUNTED = /\/api\/v1\/stock\?.*filter=uncounted/;

const stock = (page: Page) => page.getByRole("table", { name: "Stock" });
const toCount = (page: Page) => page.getByRole("table", { name: "Products to count" });
const row = (page: Page, sku: string) => page.locator(`[data-row-id="${ids[sku]}"]`);
const quantity = (page: Page, sku: string) => row(page, sku).getByRole("textbox");
const totals = (page: Page) => page.locator("[data-slot=opening-totals]");
const review = (page: Page) => page.getByRole("button", { name: "Review and post" });
const dialog = (page: Page) => page.getByRole("alertdialog", { name: "Post opening stock?" });
const confirm = (page: Page) => dialog(page).getByRole("button", { name: "Post opening stock" });
const posted = (page: Page) => page.getByText("Opening stock posted", { exact: true });

/** The toast, then the Stock tab: both pages have a search field, so the address decides. */
async function postedAndBack(page: Page) {
  await expect(posted(page)).toBeVisible();
  await expect(page).toHaveURL(/\/inventory\/stock$/);
}

async function go(page: Page, path: string) {
  await page.goto(path);
  await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
}

/** The opening page for client A, narrowed to this spec's products. */
async function openCount(page: Page, query = `?q=${PREFIX}`) {
  await go(page, `/inventory/stock/opening${query}`);
  await chooseA(page);
}

async function chooseA(page: Page) {
  await page.getByRole("combobox", { name: "Client" }).click();
  await page.getByRole("combobox", { name: "Search clients" }).fill(A);
  await page.getByRole("option", { name: A }).click();
  await expect(toCount(page).locator("[data-row-id]").first()).toBeVisible();
}

async function search(page: Page, text: string) {
  await page.getByLabel("Search", { exact: true }).fill(text);
  await expect
    .poll(() => new URL(page.url()).searchParams.get("q") ?? "", { message: "?q=" })
    .toBe(text);
}

/** Products made through the API by the signed in admin. */
async function makeProducts(page: Page, client: string, skus: string[]) {
  const made = await page.evaluate(
    async ([name, codes]) => {
      const context = (await (await fetch("/api/v1/me/context")).json()) as {
        clients: { id: string; name: string }[];
      };
      const clientId = context.clients.find((c) => c.name === name)!.id;
      const out: [string, string][] = [];
      for (const sku of codes) {
        const res = await fetch("/api/v1/skus", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ clientId, sku, name: `Mug ${sku}` }),
        });
        if (res.status !== 201) throw new Error(`product ${sku}: ${res.status}`);
        out.push([sku, ((await res.json()) as { id: string }).id]);
      }
      return { clientId, out };
    },
    [client, skus] as const,
  );
  for (const [sku, id] of made.out) ids[sku] = id;
  ids[client] = made.clientId;
}

/** A post outside the page, as a colleague's would be. */
const postAside = (page: Page, sku: string, units: number) =>
  page.evaluate(
    async ([clientId, skuId, n]) => {
      const res = await fetch("/api/v1/stock/opening", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify({ clientId, lines: [{ skuId, quantity: n }] }),
      });
      return res.status;
    },
    [ids[A]!, ids[sku]!, units] as const,
  );

test("products that nobody counted say so on the Stock tab", async ({ page }) => {
  await signInAs(page, ADMIN);
  await makeProducts(
    page,
    A,
    Array.from({ length: 9 }, (_, i) => `${PREFIX}-A${i + 1}`),
  );
  await makeProducts(page, B, [`${PREFIX}-B1`]);
  await go(page, "/inventory");
  const tabs = page.getByRole("navigation", { name: "Inventory sections" });
  await expect(tabs.getByRole("link", { name: "Products" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await tabs.getByRole("link", { name: "Stock" }).click();
  await expect(page).toHaveURL(/\/inventory\/stock$/);
  await expect(tabs.getByRole("link", { name: "Stock" })).toHaveAttribute("aria-current", "page");
  await search(page, PREFIX);
  await expect(stock(page).getByRole("columnheader")).toHaveText([
    "Product",
    "SKU",
    "Client",
    "On hand",
  ]);
  await expect(stock(page).locator("[data-row-id]")).toHaveCount(10);
  // Newest first.
  await expect(stock(page).locator("[data-row-id]").first()).toHaveAttribute(
    "data-row-id",
    ids[`${PREFIX}-B1`]!,
  );
  await expect(row(page, `${PREFIX}-A1`).locator("td").last()).toHaveText("Not counted");
  await search(page, "nothing like this");
  await expect(page.getByText("No products match your search")).toBeVisible();
});

test("the operator counts two products of client A and sees both numbers", async ({ page }) => {
  await signInAs(page, OPERATOR);
  await go(page, "/inventory/stock");
  await page.getByRole("link", { name: "Enter opening stock" }).click();
  await expect(page).toHaveURL(/\/inventory\/stock\/opening$/);
  await expect(page.getByText("Choose a client", { exact: true }).last()).toBeVisible();
  await expect(review(page)).toBeDisabled();
  await openCount(page);
  // Only A's products, and only those with no count.
  await expect(toCount(page).locator("[data-row-id]")).toHaveCount(9);
  await expect(row(page, `${PREFIX}-B1`)).toHaveCount(0);
  await expect(review(page)).toBeDisabled();

  await quantity(page, `${PREFIX}-A2`).fill("1200");
  await quantity(page, `${PREFIX}-A1`).fill("0");
  await expect(row(page, `${PREFIX}-A1`)).toContainText("Use a whole number from 1 to 1,000,000");
  await expect(quantity(page, `${PREFIX}-A1`)).toHaveAttribute("aria-invalid", "true");
  await expect(totals(page)).toContainText("2 products, 1,200 units");
  // A wrong count is named, and nothing is asked.
  await review(page).click();
  await expect(page.getByText(`Fix the quantity of ${PREFIX}-A1 first.`)).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
  await quantity(page, `${PREFIX}-A1`).fill("40");
  await expect(totals(page)).toContainText("2 products, 1,240 units");

  await review(page).click();
  await expect(dialog(page)).toContainText(
    "This records 1,240 units of 2 products as the opening stock of Acme Tees.",
  );
  const sent = page.waitForRequest(POST);
  await confirm(page).click();
  const request = await sent;
  // In the order they were first filled in, with a key.
  expect(request.postDataJSON()).toEqual({
    clientId: ids[A],
    lines: [
      { skuId: ids[`${PREFIX}-A2`], quantity: 1200 },
      { skuId: ids[`${PREFIX}-A1`], quantity: 40 },
    ],
  });
  expect(request.headers()["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
  await postedAndBack(page);
  await search(page, PREFIX);
  await expect(row(page, `${PREFIX}-A2`).locator("td").last()).toHaveText("1,200");
  await expect(row(page, `${PREFIX}-A1`).locator("td").last()).toHaveText("40");
  await expect(row(page, `${PREFIX}-A3`).locator("td").last()).toHaveText("Not counted");
  // Counted products are not offered again.
  await openCount(page);
  await expect(toCount(page).locator("[data-row-id]")).toHaveCount(7);
});

test("a product counted in the meantime is refused at its row, and can be left out", async ({
  page,
}) => {
  await signInAs(page, OPERATOR);
  await openCount(page);
  await quantity(page, `${PREFIX}-A3`).fill("3");
  await quantity(page, `${PREFIX}-A4`).fill("4");
  expect(await postAside(page, `${PREFIX}-A4`, 44)).toBe(201);
  await review(page).click();
  await confirm(page).click();
  await expect(dialog(page)).toHaveCount(0);
  const message = "This product already has stock on record. Correct it instead.";
  const notice = page.getByRole("alert").filter({ hasText: `${PREFIX}-A4: ${message}` });
  await expect(notice).toBeVisible();
  await expect(row(page, `${PREFIX}-A4`)).toContainText(message);
  await expect(quantity(page, `${PREFIX}-A3`)).toHaveValue("3");
  // All or nothing: the other product was not posted either.
  await notice.getByRole("button", { name: "Leave it out" }).click();
  await expect(notice).toHaveCount(0);
  await expect(quantity(page, `${PREFIX}-A4`)).toHaveValue("");
  await expect(totals(page)).toContainText("1 product, 3 units");
  await review(page).click();
  await confirm(page).click();
  await postedAndBack(page);
  await search(page, PREFIX);
  await expect(row(page, `${PREFIX}-A3`).locator("td").last()).toHaveText("3");
  await expect(row(page, `${PREFIX}-A4`).locator("td").last()).toHaveText("44");
});

test("a post with no answer keeps the dialog; trying again sends the same key and posts once", async ({
  page,
}) => {
  // The web gives up after 30 seconds; here after 2.
  await page.addInitScript(() => {
    const real = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = (ms) => real(ms === 30_000 ? 2_000 : ms);
  });
  await signInAs(page, OPERATOR);
  await openCount(page);
  const requests: Request[] = [];
  await page.route(POST, async (route) => {
    requests.push(route.request());
    // The server does the first one, and its answer never arrives.
    if (requests.length === 1) await route.fetch();
    else await route.continue();
  });
  await quantity(page, `${PREFIX}-A5`).fill("5");
  await review(page).click();
  await confirm(page).click();
  // While it runs, neither Esc nor Cancel closes the dialog.
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByRole("alert")).toContainText(
    "Try again: the same stock is never posted twice.",
  );
  // Nothing is sent again by itself.
  await page.waitForTimeout(500);
  expect(requests).toHaveLength(1);
  await confirm(page).click();
  await postedAndBack(page);
  expect(requests).toHaveLength(2);
  const [first, second] = requests.map((r) => [
    r.headers()["idempotency-key"],
    r.postDataJSON() as unknown,
  ]);
  expect(second).toEqual(first);
  await search(page, `${PREFIX}-A5`);
  await expect(row(page, `${PREFIX}-A5`).locator("td").last()).toHaveText("5");
});

test("someone who left before the answer stays where they went, and is told", async ({ page }) => {
  await signInAs(page, OPERATOR);
  // Links only: a full page load would end the request with the page.
  await go(page, "/settings");
  await page.locator("[data-slot=sidebar]").getByRole("link", { name: "Inventory" }).click();
  await page.getByRole("link", { name: "Stock", exact: true }).click();
  await page.getByRole("link", { name: "Enter opening stock" }).click();
  await chooseA(page);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(POST, async (route) => {
    const res = await route.fetch();
    await held;
    await route.fulfill({ response: res });
  });
  await quantity(page, `${PREFIX}-A6`).fill("6");
  await review(page).click();
  const sent = page.waitForRequest(POST);
  await confirm(page).click();
  await sent;
  await page.evaluate(() => window.history.go(-3));
  await expect(page).toHaveURL(/\/settings$/);
  release();
  await expect(posted(page)).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(/\/settings$/);
});

test("a search and Load more keep what was typed, and the totals count it all", async ({
  page,
}) => {
  await signInAs(page, OPERATOR);
  // The real server's pages, one product long.
  await page.route(UNCOUNTED, (route) =>
    route.continue({ url: route.request().url().replace("limit=100", "limit=1") }),
  );
  await openCount(page);
  // Three are left: A7, A8 and A9, newest first.
  await expect(toCount(page).locator("[data-row-id]")).toHaveCount(1);
  await quantity(page, `${PREFIX}-A9`).fill("9");
  await page.getByRole("button", { name: "Load more" }).click();
  await quantity(page, `${PREFIX}-A8`).fill("8");
  await expect(quantity(page, `${PREFIX}-A9`)).toHaveValue("9");
  // A product beyond the loaded pages is reached by search.
  await search(page, `${PREFIX}-A7`);
  await quantity(page, `${PREFIX}-A7`).fill("7");
  await expect(row(page, `${PREFIX}-A9`)).toHaveCount(0);
  await expect(totals(page)).toContainText("3 products, 24 units");
  await search(page, PREFIX);
  await expect(quantity(page, `${PREFIX}-A9`)).toHaveValue("9");
  await page.getByRole("button", { name: "Load more" }).click();
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(quantity(page, `${PREFIX}-A7`)).toHaveValue("7");
  await expect(page.getByRole("button", { name: "Load more" })).toHaveCount(0);
  // A page that fails says so at its button, and the rows stay.
  await search(page, `${PREFIX}-A`);
  await expect(toCount(page).locator("[data-row-id]")).toHaveCount(1);
  await page.unroute(UNCOUNTED);
  await page.route(UNCOUNTED, (route) =>
    route.fulfill({ status: 500, json: { code: "INTERNAL_ERROR", message: "Something broke" } }),
  );
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(page.getByText("The next products could not be loaded.")).toBeVisible();
  await expect(quantity(page, `${PREFIX}-A9`)).toHaveValue("9");
});

test("another client has its own counts", async ({ page }) => {
  await signInAs(page, OPERATOR);
  await openCount(page);
  await quantity(page, `${PREFIX}-A9`).fill("9");
  const pick = async (name: string) => {
    await page.getByRole("combobox", { name: "Client" }).click();
    await page.getByRole("option", { name }).click();
  };
  await pick(B);
  await expect(row(page, `${PREFIX}-B1`)).toBeVisible();
  await expect(row(page, `${PREFIX}-A9`)).toHaveCount(0);
  await expect(totals(page)).toContainText("0 products, 0 units");
  await expect(review(page)).toBeDisabled();
  await pick(A);
  await expect(quantity(page, `${PREFIX}-A9`)).toHaveValue("9");
});

test("more than 200 products can't be posted at once", async ({ page }) => {
  await signInAs(page, OPERATOR);
  await page.route(UNCOUNTED, (route) =>
    route.fulfill({
      json: {
        items: Array.from({ length: 201 }, (_, i) => ({
          sku: { id: crypto.randomUUID(), sku: `MANY-${i}`, name: `Many ${i}`, imageUrl: null },
          client: { id: ids[A], code: "ACME", name: A },
          onHand: 0,
          counted: false,
          postable: true,
        })),
        nextCursor: null,
      },
    }),
  );
  await openCount(page, "");
  const fields = toCount(page).getByRole("textbox");
  await expect(fields).toHaveCount(201);
  for (let i = 0; i < 200; i++) await fields.nth(i).fill("1");
  await expect(review(page)).toBeEnabled();
  await fields.nth(200).fill("1");
  await expect(review(page)).toBeDisabled();
  await expect(totals(page)).toContainText("At most 200 products per post. Post these first.");
  // The totals stay in view at the top of a long list.
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(totals(page)).toBeInViewport();
});

test("the client admin of A sees A's numbers and can't count", async ({ page }) => {
  await signInAs(page, CLIENT_ADMIN);
  await go(page, `/inventory/stock?q=${PREFIX}`);
  await expect(row(page, `${PREFIX}-A2`).locator("td").last()).toHaveText("1,200");
  await expect(stock(page).locator("[data-row-id]")).toHaveCount(9);
  await expect(row(page, `${PREFIX}-B1`)).toHaveCount(0);
  await expect(stock(page).getByRole("columnheader", { name: "Client" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Enter opening stock" })).toHaveCount(0);
  const res = await page.goto("/inventory/stock/opening");
  expect(res!.status()).toBe(404);
  await expect(page.getByRole("button", { name: "Review and post" })).toHaveCount(0);
});

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 390]) {
    test(`no serious axe issue on both pages, ${theme} at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.addInitScript((t) => window.localStorage.setItem("theme", t), theme);
      await signInAs(page, OPERATOR);
      await go(page, `/inventory/stock?q=${PREFIX}`);
      await expect(row(page, `${PREFIX}-A2`)).toBeVisible();
      const fits = async () => {
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        );
        expect(await seriousAxe(page)).toEqual([]);
      };
      await fits();
      if (width === 390) {
        // The number is what this page is for: on a phone it sits under the name.
        const under = row(page, `${PREFIX}-A2`).getByText(/1,200 on hand/);
        await expect(under).toBeInViewport({ ratio: 1 });
        expect(await under.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      }
      await openCount(page);
      await quantity(page, `${PREFIX}-A9`).fill("0");
      await expect(quantity(page, `${PREFIX}-A9`)).toBeInViewport({ ratio: 1 });
      await expect(
        row(page, `${PREFIX}-A9`).getByText(`${PREFIX}-A9`, { exact: true }),
      ).toBeInViewport();
      await fits();
      await quantity(page, `${PREFIX}-A9`).fill("9");
      await review(page).click();
      await expect(dialog(page)).toBeVisible();
      await fits();
    });
  }
}
