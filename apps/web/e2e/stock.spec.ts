import { expect, test, type Locator, type Page, type Request } from "@playwright/test";
import { seriousAxe } from "./axe";
import { acceptInvite, invite, reconnectRefused, signInAs } from "./session";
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

const ON_RECORD = "This product already has stock on record. Correct it instead.";
const POST = "**/api/v1/stock/opening";
const UNCOUNTED = /\/api\/v1\/stock\?.*filter=uncounted/;

const stock = (page: Page) => page.getByRole("table", { name: "Stock" });
const toCount = (page: Page) => page.getByRole("table", { name: "Products to count" });
const row = (page: Page, sku: string) => page.locator(`[data-row-id="${ids[sku]}"]`);
/** On hand, then Reserved and Available (spec 0021), are the last three columns. */
const onHandCell = (of: Locator) => of.locator("td:nth-last-child(3)");
const quantity = (page: Page, sku: string) => row(page, sku).getByRole("textbox");
const totals = (page: Page) => page.locator("[data-slot=opening-totals]");
const review = (page: Page) => page.getByRole("button", { name: "Review and save" });
const dialog = (page: Page) => page.getByRole("alertdialog", { name: "Save opening stock?" });
const confirm = (page: Page) => dialog(page).getByRole("button", { name: "Save opening stock" });
const posted = (page: Page) => page.getByText("Opening stock saved", { exact: true });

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
    "Reserved",
    "Available",
  ]);
  await expect(stock(page).locator("[data-row-id]")).toHaveCount(10);
  // Newest first.
  await expect(stock(page).locator("[data-row-id]").first()).toHaveAttribute(
    "data-row-id",
    ids[`${PREFIX}-B1`]!,
  );
  await expect(row(page, `${PREFIX}-A1`).locator("td").filter({ visible: true })).toHaveText([
    new RegExp(`Mug ${PREFIX}-A1`),
    `${PREFIX}-A1`,
    A,
    "Not counted",
    "0",
    "0",
  ]);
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
  await expect(row(page, `${PREFIX}-A1`)).toContainText("Use a whole number from 1 to 1000000");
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
  await expect(onHandCell(row(page, `${PREFIX}-A2`))).toHaveText("1,200");
  await expect(onHandCell(row(page, `${PREFIX}-A1`))).toHaveText("40");
  await expect(onHandCell(row(page, `${PREFIX}-A3`))).toHaveText("Not counted");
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
  // A short line on top; the reason once, beside the product.
  const notice = page.getByRole("alert").filter({ hasText: "Nothing was saved." });
  await expect(notice).toContainText(`Nothing was saved. ${PREFIX}-A4 already has a count.`);
  await expect(row(page, `${PREFIX}-A4`)).toContainText(ON_RECORD);
  await expect(page.getByText(ON_RECORD)).toHaveCount(1);
  await expect(quantity(page, `${PREFIX}-A3`)).toHaveValue("3");
  // All or nothing: the other product was not posted either.
  await notice.getByRole("button", { name: "Leave it out" }).click();
  await expect(notice).toHaveCount(0);
  await expect(page.getByText("1 product left out.")).toBeVisible();
  await expect(row(page, `${PREFIX}-A4`)).toHaveCount(0);
  await expect(totals(page)).toContainText("1 product, 3 units");
  await review(page).click();
  await confirm(page).click();
  await postedAndBack(page);
  await search(page, PREFIX);
  await expect(onHandCell(row(page, `${PREFIX}-A3`))).toHaveText("3");
  await expect(onHandCell(row(page, `${PREFIX}-A4`))).toHaveText("44");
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
    "Try again: the same stock is never saved twice.",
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
  await expect(onHandCell(row(page, `${PREFIX}-A5`))).toHaveText("5");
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

test("a search and Show more keep what was typed, and the totals count it all", async ({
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
  await page.getByRole("button", { name: "Show more" }).click();
  await quantity(page, `${PREFIX}-A8`).fill("8");
  await expect(quantity(page, `${PREFIX}-A9`)).toHaveValue("9");
  // A product beyond the loaded pages is reached by search.
  await search(page, `${PREFIX}-A7`);
  await quantity(page, `${PREFIX}-A7`).fill("7");
  await expect(row(page, `${PREFIX}-A9`)).toHaveCount(0);
  await expect(totals(page)).toContainText("3 products, 24 units");
  await search(page, PREFIX);
  await expect(quantity(page, `${PREFIX}-A9`)).toHaveValue("9");
  await page.getByRole("button", { name: "Show more" }).click();
  await page.getByRole("button", { name: "Show more" }).click();
  await expect(quantity(page, `${PREFIX}-A7`)).toHaveValue("7");
  await expect(page.getByRole("button", { name: "Show more" })).toHaveCount(0);
  // A page that fails says so at its button, and the rows stay.
  await search(page, `${PREFIX}-A`);
  await expect(toCount(page).locator("[data-row-id]")).toHaveCount(1);
  await page.unroute(UNCOUNTED);
  await page.route(UNCOUNTED, (route) =>
    route.fulfill({ status: 500, json: { code: "INTERNAL_ERROR", message: "Something broke" } }),
  );
  await page.getByRole("button", { name: "Show more" }).click();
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
          reserved: 0,
          available: 0,
          safetyStock: 0,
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
  await expect(totals(page)).toContainText(
    "You can save 200 products at a time. Clear 1 for now, save, then enter that one.",
  );
  // The totals stay in view at the top of a long list.
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(totals(page)).toBeInViewport();
  // On a phone the whole sentence shows: it wraps, and nothing cuts it.
  await page.setViewportSize({ width: 390, height: 844 });
  const sentence = totals(page).getByRole("status");
  await expect(sentence).toBeInViewport({ ratio: 1 });
  expect(await totals(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("the admin can neither archive A nor make it shipping only while it has stock", async ({
  page,
}) => {
  await signInAs(page, ADMIN);
  await go(page, `/stores?client=${ids[A]}`);
  const drawer = page.getByRole("dialog", { name: A, exact: true });
  await drawer.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Archive" }).click();
  const ask = page.getByRole("alertdialog", { name: "Archive this client?" });
  await ask.getByRole("button", { name: "Archive client" }).click();
  const message = "This client still has stock on hand. Send it back and remove it first.";
  await expect(ask.getByRole("alert")).toHaveText(message);
  await ask.getByRole("button", { name: "Cancel" }).click();

  // Edit is the main button for some statuses and in the menu for others.
  const main = drawer.getByRole("button", { name: "Edit", exact: true });
  if (await main.isVisible()) {
    await main.click();
  } else {
    await drawer.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
  }
  const form = page.getByRole("dialog", { name: "Edit client" });
  const shippingOnly = form.getByRole("switch", { name: "Shipping only" });
  await expect(
    form.getByText(
      "Skips stock reservation. It can change only while the client has no open orders and no stock on hand.",
    ),
  ).toBeVisible();
  await shippingOnly.click();
  await form.getByRole("button", { name: "Save client" }).click();
  await expect(form.getByText(message)).toBeVisible();
  await expect(shippingOnly).toBeFocused();
});

test("the client admin of A sees A's numbers and can't count", async ({ page }) => {
  await signInAs(page, CLIENT_ADMIN);
  await go(page, `/inventory/stock?q=${PREFIX}`);
  await expect(onHandCell(row(page, `${PREFIX}-A2`))).toHaveText("1,200");
  await expect(stock(page).locator("[data-row-id]")).toHaveCount(9);
  await expect(row(page, `${PREFIX}-B1`)).toHaveCount(0);
  await expect(stock(page).getByRole("columnheader", { name: "Client" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Enter opening stock" })).toHaveCount(0);
  const res = await page.goto("/inventory/stock/opening");
  expect(res!.status()).toBe(404);
  await expect(page.getByRole("button", { name: "Review and save" })).toHaveCount(0);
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
        const under = row(page, `${PREFIX}-A2`).getByText("1,200 on hand · 1,200 available");
        await expect(under).toBeInViewport({ ratio: 1 });
        expect(await under.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        // What sits there has no column of its own, so nothing is cut off at the edge.
        await expect(stock(page).locator("th:visible")).toHaveText(["Product", "Client"]);
        await expect(page.getByRole("region", { name: /scrolls sideways/ })).toHaveCount(0);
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

test.describe("what the reviews of 26 Dec 2026 found", () => {
  const F = "FIX";
  const notice = (page: Page, text: string) => page.getByRole("alert").filter({ hasText: text });
  const count = async (page: Page, counts: Record<string, string>) => {
    for (const [sku, text] of Object.entries(counts))
      await quantity(page, `${F}-${sku}`).fill(text);
  };
  /** Counted by a colleague while the page is open. */
  const aside = async (page: Page, ...skus: string[]) => {
    for (const sku of skus) expect(await postAside(page, `${F}-${sku}`, 1)).toBe(201);
  };
  const onHand = async (page: Page, sku: string, text: string) => {
    await search(page, `${F}-${sku}`);
    await expect(onHandCell(row(page, `${F}-${sku}`))).toHaveText(text);
  };

  test("setup: products of their own", async ({ page }) => {
    await signInAs(page, ADMIN);
    await makeProducts(
      page,
      A,
      Array.from({ length: 12 }, (_, i) => `${F}-${String(i + 1).padStart(2, "0")}`),
    );
  });

  test("a wrong quantity whose row is gone can be left out", async ({ page }) => {
    await signInAs(page, OPERATOR);
    await openCount(page, `?q=${F}`);
    await count(page, { "01": "0", "02": "2" });
    await aside(page, "01");
    await search(page, `${F}-0`); // a new read of the list
    await expect(row(page, `${F}-01`)).toHaveCount(0);
    await review(page).click();
    const wrong = notice(page, `Fix the quantity of ${F}-01 first.`);
    await wrong.getByRole("button", { name: "Leave it out" }).click();
    await expect(wrong).toHaveCount(0);
    await expect(page.getByText("1 product left out.")).toBeVisible();
    await expect(totals(page)).toContainText("1 product, 2 units");
    await review(page).click();
    await expect(dialog(page)).toBeVisible();
  });

  test("a save whose answer was lost is found again after the dialog was closed", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const real = AbortSignal.timeout.bind(AbortSignal);
      AbortSignal.timeout = (ms) => real(ms === 30_000 ? 2_000 : ms);
    });
    await signInAs(page, OPERATOR);
    await openCount(page, `?q=${F}`);
    const requests: Request[] = [];
    await page.route(POST, async (route) => {
      requests.push(route.request());
      if (requests.length === 1) await route.fetch();
      else await route.continue();
    });
    await count(page, { "03": "3" });
    await review(page).click();
    await confirm(page).click();
    await expect(dialog(page).getByRole("alert")).toBeVisible();
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    // It did land, so the row is gone; what was typed is not, and the page says what to do.
    await expect(row(page, `${F}-03`)).toHaveCount(0);
    await expect(totals(page)).toContainText("1 product, 3 units");
    const maybe = page.getByText(/The last save got no answer/);
    await expect(maybe).toBeVisible();
    await page.waitForTimeout(500);
    expect(requests).toHaveLength(1); // nothing by itself
    // Other counts are another save: the line goes, and comes back with the first ones.
    await count(page, { "02": "2" });
    await expect(maybe).toHaveCount(0);
    await count(page, { "02": "" });
    await expect(maybe).toBeVisible();
    await review(page).click();
    await confirm(page).click();
    await postedAndBack(page);
    const [first, second] = requests.map((r) => [
      r.headers()["idempotency-key"],
      r.postDataJSON() as unknown,
    ]);
    expect(second).toEqual(first);
    await onHand(page, "03", "3");
  });

  test("an answer that settles a lost save takes the line away; any other keeps the key", async ({
    page,
  }) => {
    await signInAs(page, OPERATOR);
    await openCount(page, `?q=${F}`);
    const keys: (string | undefined)[] = [];
    await page.route(POST, async (route) => {
      // The page saves two products; the colleague's own save, of one, goes through.
      const { lines } = route.request().postDataJSON() as { lines: unknown[] };
      if (lines.length === 1) return route.continue();
      keys.push(route.request().headers()["idempotency-key"]);
      if (keys.length === 1) return route.abort(); // never reached the server
      if (keys.length === 2) {
        return route.fulfill({
          status: 429,
          json: { code: "TOO_MANY_REQUESTS", message: "Too many requests." },
        });
      }
      return route.continue();
    });
    const maybe = page.getByText(/The last save got no answer/);
    const tryOnce = async () => {
      await review(page).click();
      await confirm(page).click();
    };
    const cancel = async () => {
      await expect(dialog(page).getByRole("alert")).toBeVisible();
      await dialog(page).getByRole("button", { name: "Cancel" }).click();
    };
    await count(page, { "11": "11", "12": "12" });
    await tryOnce();
    await cancel();
    await expect(maybe).toBeVisible();
    // Refused before the server looked at anything: still not known.
    await tryOnce();
    await cancel();
    await expect(maybe).toBeVisible();
    await aside(page, "11");
    await tryOnce();
    await expect(notice(page, `Nothing was saved. ${F}-11 already has a count.`)).toBeVisible();
    await expect(maybe).toHaveCount(0);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
    // Settled, so the same counts are a new save now.
    await tryOnce();
    await expect.poll(() => keys.length).toBe(4);
    expect(keys[3]).not.toBe(keys[0]);
  });

  test("every product counted meanwhile is left out in one press", async ({ page }) => {
    await signInAs(page, OPERATOR);
    // One question per product filled in, however many products the client has.
    const asked: string[] = [];
    page.on("request", (r) => {
      const id = /\/api\/v1\/stock\/([0-9a-f-]{36})$/.exec(r.url())?.[1];
      if (id) asked.push(id);
    });
    await openCount(page, `?q=${F}-04`);
    for (const sku of ["04", "05", "06", "07"]) {
      await search(page, `${F}-${sku}`);
      await count(page, { [sku]: "9" });
    }
    await aside(page, "04", "05", "06");
    await review(page).click();
    await confirm(page).click();
    await expect(dialog(page)).toHaveCount(0);
    const several = notice(page, "Nothing was saved. 3 products already have a count.");
    await expect(several).toBeVisible();
    expect(asked.sort()).toEqual(["04", "05", "06", "07"].map((n) => ids[`${F}-${n}`]!).sort());
    // Beside each of them, though the search and the list no longer show them.
    for (const sku of ["04", "05", "06"]) {
      await expect(row(page, `${F}-${sku}`)).toContainText(ON_RECORD);
      await expect(quantity(page, `${F}-${sku}`)).toHaveValue("9");
    }
    await expect(totals(page)).toContainText("4 products, 36 units");
    await several.getByRole("button", { name: "Leave them out" }).click();
    await expect(page.getByText("3 products left out.")).toBeVisible();
    await expect(totals(page)).toContainText("1 product, 9 units");
    await review(page).click();
    await confirm(page).click();
    await postedAndBack(page);
    await onHand(page, "07", "9");
    await onHand(page, "04", "1");
  });

  test("what one client was refused for does not show under another", async ({ page }) => {
    await signInAs(page, OPERATOR);
    const pick = async (name: string) => {
      await page.locator("[data-slot=sidebar] [data-slot=client-switcher]").click();
      await page.getByRole("menuitem", { name }).click();
    };
    await go(page, `/inventory/stock/opening?q=${F}`);
    await pick(A);
    await count(page, { "08": "0", "09": "9" });
    await review(page).click();
    const wrong = notice(page, `Fix the quantity of ${F}-08 first.`);
    await expect(wrong).toBeVisible();
    await count(page, { "08": "8" });
    await aside(page, "08");
    await review(page).click();
    await confirm(page).click();
    const refused = notice(page, `${F}-08 already has a count.`);
    await expect(refused).toBeVisible();
    await search(page, "");
    await pick(B);
    await expect(row(page, `${PREFIX}-B1`)).toBeVisible();
    await expect(refused).toHaveCount(0);
    // Nor is a wrong count named here before the button was pressed here.
    await quantity(page, `${PREFIX}-B1`).fill("0");
    await expect(notice(page, "Fix the quantity")).toHaveCount(0);
    await pick(A);
    await expect(refused).toBeVisible();
  });

  test("a pasted number is never cut into another one", async ({ page }) => {
    await signInAs(page, OPERATOR);
    await openCount(page, `?q=${F}`);
    await quantity(page, `${F}-10`).focus();
    await page.keyboard.insertText(`${" ".repeat(9)}400`);
    await expect(totals(page)).toContainText("1 product, 400 units");
  });

  test("clients that could not be loaded are not said to be missing", async ({ page }) => {
    await signInAs(page, OPERATOR);
    await page.route("**/api/v1/me/context", (route) =>
      route.fulfill({ status: 500, json: { code: "INTERNAL_ERROR", message: "Something broke" } }),
    );
    await go(page, "/inventory/stock/opening");
    await expect(page.getByText(/Your clients could not be loaded/)).toBeVisible();
    await expect(page.getByText("No clients yet")).toHaveCount(0);
  });

  const pick = async (page: Page, name: string) => {
    await page.getByRole("combobox", { name: "Client" }).click();
    await page.getByRole("option", { name }).click();
  };
  const READS = ["/api/v1/me/context", "/api/v1/stock"];

  test("a session that ends keeps the counts typed, and only those keep the page", async ({
    page,
  }) => {
    await signInAs(page, OPERATOR);
    await openCount(page, `?q=${F}`);
    await count(page, { "12": "12" });
    await page.context().clearCookies();
    await reconnectRefused(page, READS);
    // Give a wrong redirect the time to happen, then look.
    await page.waitForTimeout(1_000);
    await expect(page).toHaveURL(/\/inventory\/stock\/opening/);
    await expect(quantity(page, `${F}-12`)).toHaveValue("12");
    // With the last count gone there is nothing to keep: the page asks again and leaves.
    await count(page, { "12": "" });
    await expect(page).toHaveURL(/\/sign-in$/);
  });

  test("with nothing typed, a session that ended goes to sign in", async ({ page }) => {
    await signInAs(page, OPERATOR);
    await openCount(page, `?q=${F}`);
    await page.context().clearCookies();
    await reconnectRefused(page, READS);
    await expect(page).toHaveURL(/\/sign-in$/);
  });

  test("a second try that meets an ended session says nothing about the first", async ({
    page,
  }) => {
    await signInAs(page, OPERATOR);
    await openCount(page, `?q=${F}`);
    let tries = 0;
    await page.route(POST, async (route) => {
      tries++;
      // The first one lands, and its answer is lost.
      if (tries > 1) return route.continue();
      await route.fetch();
      await route.abort();
    });
    await count(page, { "02": "2" });
    await review(page).click();
    await confirm(page).click();
    await expect(dialog(page).getByRole("alert")).toBeVisible();
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await page.context().clearCookies();
    await review(page).click();
    await confirm(page).click();
    const alert = dialog(page).getByRole("alert");
    await expect(alert).toContainText("Your session has ended.");
    await expect(alert).not.toContainText("nothing was saved");
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    // Nor with other counts of this client: some of them may have been saved by the first.
    await count(page, { "12": "12" });
    await review(page).click();
    await confirm(page).click();
    await expect(alert).toContainText("Your session has ended.");
    await expect(alert).not.toContainText("nothing was saved");
    expect(tries).toBe(3);
  });

  test("a first try that meets an ended session does say so", async ({ page }) => {
    await signInAs(page, OPERATOR);
    await openCount(page, `?q=${F}`);
    await count(page, { "12": "12" });
    await page.context().clearCookies();
    await review(page).click();
    await confirm(page).click();
    await expect(dialog(page).getByRole("alert")).toContainText(
      "Your session has ended, so nothing was saved.",
    );
  });

  test("saving one client keeps what was typed for another", async ({ page }) => {
    await signInAs(page, OPERATOR);
    await openCount(page, `?q=${PREFIX}`);
    await pick(page, B);
    await quantity(page, `${PREFIX}-B1`).fill("4");
    await pick(page, A);
    await search(page, F);
    await count(page, { "10": "10" });
    await review(page).click();
    await confirm(page).click();
    await expect(posted(page)).toBeVisible();
    // Still here, on the client whose counts are not saved, and the page says so.
    await expect(
      page.getByText(`${A} is saved. The counts you typed for ${B} are not saved yet.`),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/inventory\/stock\/opening$/);
    await expect(page.getByRole("combobox", { name: "Client" })).toContainText(B);
    await expect(quantity(page, `${PREFIX}-B1`)).toHaveValue("4");
    await expect(totals(page)).toContainText("1 product, 4 units");
    // Nothing of the saved client is left to send twice.
    await pick(page, A);
    await expect(totals(page)).toContainText("0 products, 0 units");
    await pick(page, B);
    await review(page).click();
    await confirm(page).click();
    // The last one: now the Stock tab opens.
    await expect(page).toHaveURL(/\/inventory\/stock$/);
    await search(page, `${PREFIX}-B1`);
    await expect(onHandCell(row(page, `${PREFIX}-B1`))).toHaveText("4");
  });
});

// Spec 0017 slice 2: AC-15, AC-23 and the rest of AC-25.
test.describe("corrections and the history", () => {
  const C = "COR";
  const SUPERVISOR = "supervisor.stock.e2e@example.com";
  const ADJUST = "**/api/v1/stock/adjustments";
  const code = (n: string) => `${C}-${n}`;
  const drawer = (page: Page, n: string) =>
    page.getByRole("dialog", { name: `Mug ${code(n)}`, exact: true });
  const onHand = (page: Page, n: string) =>
    drawer(page, n).locator("dl > div").filter({ hasText: "On hand" }).locator("dd");
  const history = (page: Page) => page.getByRole("list", { name: "History" }).getByRole("listitem");
  const correctButton = (page: Page, n: string) =>
    drawer(page, n).getByRole("button", { name: "Correct stock" });
  const form = (page: Page) => page.getByRole("dialog", { name: "Correct stock" });
  const ask = (page: Page) => page.getByRole("alertdialog", { name: "Save this correction?" });
  const save = (page: Page) => ask(page).getByRole("button", { name: "Save correction" });
  const corrected = (page: Page) => page.getByText("Stock corrected", { exact: true });

  async function openDrawer(page: Page, n: string) {
    await go(page, `/inventory/stock?q=${C}&sku=${ids[code(n)]}`);
    await expect(drawer(page, n)).toBeVisible();
  }
  async function choose(page: Page, field: string, option: string) {
    await form(page).getByRole("combobox", { name: field }).click();
    await page.getByRole("option", { name: option, exact: true }).click();
  }
  /** Fills in the form; the direction only for a reason that leaves it open. */
  async function fill(
    page: Page,
    n: string,
    what: { reason: string; way?: "Add" | "Remove"; quantity: string; note?: string },
  ) {
    await correctButton(page, n).click();
    await choose(page, "Reason", what.reason);
    if (what.way) await choose(page, "Add or remove", what.way);
    await form(page).getByLabel("Quantity").fill(what.quantity);
    if (what.note !== undefined) await form(page).getByLabel(/^Note/).fill(what.note);
  }
  const reviewIt = (page: Page) => form(page).getByRole("button", { name: "Review" }).click();
  /** A correction outside the page, as a colleague's would be. */
  const correctAside = (page: Page, n: string, direction: "add" | "remove", quantity: number) =>
    page.evaluate(
      async ([skuId, way, units]) => {
        const res = await fetch("/api/v1/stock/adjustments", {
          method: "POST",
          headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
          body: JSON.stringify({
            skuId,
            direction: way,
            quantity: units,
            reason: "count_correction",
          }),
        });
        return res.status;
      },
      [ids[code(n)]!, direction, quantity] as const,
    );
  const shortTimeout = (page: Page) =>
    page.addInitScript(() => {
      const real = AbortSignal.timeout.bind(AbortSignal);
      AbortSignal.timeout = (ms) => real(ms === 30_000 ? 2_000 : ms);
    });

  test("setup: products with a count, and a supervisor", async ({ page, browser }) => {
    await signInAs(page, ADMIN);
    const all = Array.from({ length: 9 }, (_, i) => code(String(i + 1)));
    await makeProducts(page, A, all);
    for (const sku of all.slice(0, 7)) expect(await postAside(page, sku, 40)).toBe(201);
    await invite(page, { email: SUPERVISOR, name: "Sue Pervisor", role: "supervisor" });
    const context = await browser.newContext();
    await acceptInvite(await context.newPage(), SUPERVISOR, "supervisor long passphrase 5");
    await context.close();
  });

  test("the operator opens a product, reads its history and can't correct", async ({ page }) => {
    await signInAs(page, OPERATOR);
    await go(page, `/inventory/stock?q=${C}`);
    await row(page, code("1")).click();
    await expect(page).toHaveURL(new RegExp(`sku=${ids[code("1")]}`));
    await expect(onHand(page, "1")).toHaveText("40");
    // The name is the title and shows nowhere else in the drawer.
    await expect(drawer(page, "1").getByText(`Mug ${code("1")}`)).toHaveCount(1);
    await expect(history(page)).toHaveCount(1);
    await expect(history(page).first()).toContainText("Opening stock+40");
    await expect(history(page).first()).toContainText("Owner");
    await expect(correctButton(page, "1")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(drawer(page, "1")).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`\\?q=${C}$`));
    // One that nobody counted.
    await row(page, code("9")).click();
    await expect(onHand(page, "9")).toHaveText("Not counted");
    await expect(drawer(page, "9").getByText("Nothing yet")).toBeVisible();
  });

  test("the supervisor removes 3 damaged units, and every number follows", async ({ page }) => {
    await signInAs(page, SUPERVISOR);
    await go(page, `/inventory/stock?q=${C}`);
    await row(page, code("1")).click();
    await correctButton(page, "1").click();
    // An empty form names what is missing, and sends nothing.
    await reviewIt(page);
    for (const text of ["Choose a reason", "Choose Add or Remove", "Enter a quantity"]) {
      await expect(form(page).getByText(text, { exact: true }).last()).toBeVisible();
    }
    await expect(form(page).getByRole("combobox", { name: "Reason" })).toBeFocused();
    await choose(page, "Reason", "Damaged");
    // A broken unit can only leave: text, not a choice.
    await expect(form(page).getByRole("combobox")).toHaveCount(1);
    await expect(form(page).getByText("Remove", { exact: true })).toBeVisible();
    await form(page).getByLabel("Quantity").fill("3");
    await expect(form(page).getByRole("status")).toHaveText("On hand goes from 40 to 37");
    await form(page).getByLabel("Note (optional)").fill("Crushed box");
    await reviewIt(page);
    await expect(ask(page)).toContainText(
      "This removes 3 units as Damaged, so on hand goes from 40 to 37.",
    );
    // Cancel goes back to the form, with everything still there.
    await ask(page).getByRole("button", { name: "Cancel" }).click();
    await expect(form(page).getByLabel("Quantity")).toHaveValue("3");
    await reviewIt(page);
    const sent = page.waitForRequest(ADJUST);
    await save(page).click();
    const request = await sent;
    expect(request.postDataJSON()).toEqual({
      skuId: ids[code("1")],
      direction: "remove",
      quantity: 3,
      reason: "damaged",
      note: "Crushed box",
    });
    expect(request.headers()["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
    await expect(corrected(page)).toBeVisible();
    await expect(form(page)).toHaveCount(0);
    await expect(onHand(page, "1")).toHaveText("37");
    await expect(history(page)).toHaveCount(2);
    await expect(history(page).first()).toContainText("Damaged-3");
    await expect(history(page).first()).toContainText("Crushed box");
    await page.keyboard.press("Escape");
    await expect(onHandCell(row(page, code("1")))).toHaveText("37");
  });

  test("removing too many is told how many there are, by the form and by the server", async ({
    page,
  }) => {
    await signInAs(page, SUPERVISOR);
    await openDrawer(page, "2");
    await fill(page, "2", { reason: "Other", way: "Remove", quantity: "41" });
    // At once, as an error of the field; the line lower down shows nothing, and is spoken.
    const quantity = form(page).getByLabel("Quantity");
    await expect(quantity).toHaveAttribute("aria-invalid", "true");
    await expect(quantity).toHaveAccessibleDescription("Only 40 on hand");
    const spoken = form(page).getByRole("status");
    await expect(spoken).toHaveText("Only 40 on hand");
    expect((await spoken.locator(".sr-only").boundingBox())!.width).toBeLessThanOrEqual(1);
    await reviewIt(page);
    await expect(ask(page)).toHaveCount(0);
    await expect(form(page).getByText("Only 40 on hand")).toHaveCount(2);
    await expect(form(page).getByText("Say why in a note")).toBeVisible();
    await expect(form(page).getByLabel("Quantity")).toBeFocused();
    // Right for what this page knows; a colleague was faster.
    await form(page).getByLabel("Quantity").fill("40");
    await form(page).getByLabel("Note", { exact: true }).fill("Shelf cleared");
    await reviewIt(page);
    expect(await correctAside(page, "2", "remove", 30)).toBe(201);
    await save(page).click();
    await expect(ask(page).getByRole("alert")).toHaveText("Only 10 on hand");
    await ask(page).getByRole("button", { name: "Cancel" }).click();
    // The form knows the new number now.
    await form(page).getByLabel("Quantity").fill("4");
    await expect(form(page).getByRole("status")).toHaveText("On hand goes from 10 to 6");
    await reviewIt(page);
    await save(page).click();
    await expect(corrected(page)).toBeVisible();
    await expect(onHand(page, "2")).toHaveText("6");
  });

  test("no answer: trying again sends the same key and saves once", async ({ page }) => {
    await shortTimeout(page);
    await signInAs(page, SUPERVISOR);
    await openDrawer(page, "3");
    const requests: Request[] = [];
    await page.route(ADJUST, async (route) => {
      requests.push(route.request());
      if (requests.length === 1) await route.fetch();
      else await route.continue();
    });
    await fill(page, "3", { reason: "Lost", quantity: "5" });
    await reviewIt(page);
    await save(page).click();
    await expect(ask(page).getByRole("alert")).toContainText(
      "Try again: the same correction is never saved twice.",
    );
    await page.waitForTimeout(500);
    expect(requests).toHaveLength(1); // nothing by itself
    await save(page).click();
    await expect(corrected(page)).toBeVisible();
    const [first, second] = requests.map((r) => [
      r.headers()["idempotency-key"],
      r.postDataJSON() as unknown,
    ]);
    expect(second).toEqual(first);
    await expect(onHand(page, "3")).toHaveText("35");
    await expect(history(page)).toHaveCount(2);
  });

  test("closed after no answer, the drawer reads again and says to check the history", async ({
    page,
  }) => {
    await signInAs(page, SUPERVISOR);
    await openDrawer(page, "4");
    await page.route(ADJUST, async (route) => {
      await route.fetch(); // it lands, and its answer is lost
      await route.abort();
    });
    await fill(page, "4", { reason: "Lost", quantity: "5" });
    await reviewIt(page);
    await save(page).click();
    // A lost connection leaves it as open as a timeout.
    await expect(ask(page).getByRole("alert")).toContainText("this may or may not have been saved");
    await ask(page).getByRole("button", { name: "Cancel" }).click();
    // The form is gone as well: from there a second try would have a new key.
    await expect(form(page)).toHaveCount(0);
    const warning = drawer(page, "4").getByText(
      "The last correction may or may not have been saved. Check the history before you correct again.",
    );
    await expect(warning).toBeVisible();
    await expect(onHand(page, "4")).toHaveText("35");
    await expect(history(page).first()).toContainText("Lost-5");
    // A correction that does go through takes the line away.
    await page.unroute(ADJUST);
    await fill(page, "4", { reason: "Found", quantity: "1" });
    await reviewIt(page);
    await save(page).click();
    await expect(corrected(page)).toBeVisible();
    await expect(warning).toHaveCount(0);
  });

  const WARNING =
    "The last correction may or may not have been saved. Check the history before you correct again.";
  /** It lands, and its answer is lost. */
  const loseAnswer = (page: Page) =>
    page.route(ADJUST, async (route) => {
      await route.fetch();
      await route.abort();
    });

  test("Back after no answer: the product still warns when it is opened again, here or later", async ({
    page,
  }) => {
    await signInAs(page, SUPERVISOR);
    await go(page, "/settings");
    await page.locator("[data-slot=sidebar]").getByRole("link", { name: "Inventory" }).click();
    await page.getByRole("link", { name: "Stock", exact: true }).click();
    await expect(page).toHaveURL(/\/inventory\/stock$/);
    await search(page, C);
    await loseAnswer(page);
    // Two products, each left with the browser's Back while the question is open.
    for (const n of ["3", "5"]) {
      await row(page, code(n)).click();
      await fill(page, n, { reason: "Lost", quantity: "1" });
      await reviewIt(page);
      await save(page).click();
      await expect(ask(page).getByRole("alert")).toContainText("may or may not have been saved");
      await page.goBack();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(ask(page)).toHaveCount(0);
    }
    for (const n of ["3", "5"]) {
      await row(page, code(n)).click();
      await expect(drawer(page, n).getByText(WARNING)).toBeVisible();
      // The form did not come back by itself.
      await expect(form(page)).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(drawer(page, n)).toHaveCount(0);
    }
    // Another page and back: still there. A product with no such correction has none.
    await page.locator("[data-slot=sidebar]").getByRole("link", { name: "Settings" }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await page.goBack();
    await row(page, code("5")).click();
    await expect(drawer(page, "5").getByText(WARNING)).toBeVisible();
    await page.keyboard.press("Escape");
    await row(page, code("1")).click();
    await expect(onHand(page, "1")).toHaveText("37");
    await expect(page.getByText(WARNING)).toHaveCount(0);
  });

  test("Back while the save runs: the product warns at once, and each clear answer ends only its own", async ({
    page,
  }) => {
    await signInAs(page, SUPERVISOR);
    await go(page, "/settings");
    await page.locator("[data-slot=sidebar]").getByRole("link", { name: "Inventory" }).click();
    await page.getByRole("link", { name: "Stock", exact: true }).click();
    await expect(page).toHaveURL(/\/inventory\/stock$/);
    await search(page, C);
    // Every save waits here until the test answers it.
    const held: ((answer: "refuse" | "lose") => void)[] = [];
    await page.route(ADJUST, async (route) => {
      const answer = await new Promise<"refuse" | "lose">((resolve) => held.push(resolve));
      if (answer === "lose") await route.abort();
      else
        await route.fulfill({
          status: 404,
          json: { code: "NOT_FOUND", message: "Product not found" },
        });
    });
    const warning = drawer(page, "7").getByText(WARNING);
    const startSave = async (nth: number) => {
      await fill(page, "7", { reason: "Lost", quantity: "1" });
      await reviewIt(page);
      await save(page).click();
      await expect.poll(() => held.length).toBe(nth);
    };
    const leaveAndReopen = async () => {
      await page.goBack();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(ask(page)).toHaveCount(0);
      await row(page, code("7")).click();
      await expect(onHand(page, "7")).toHaveText("40");
    };
    await row(page, code("7")).click();
    await startSave(1);
    // Nothing comes and goes behind the open question.
    await expect(page.getByText(WARNING)).toHaveCount(0);
    await leaveAndReopen();
    await expect(warning).toBeVisible();
    // A second save, left as well. The clear no to it leaves the first one open.
    await startSave(2);
    await leaveAndReopen();
    held[1]!("refuse");
    await expect(page.getByText("Product not found").first()).toBeVisible();
    await expect(warning).toBeVisible();
    // The first ends with no answer, and a clear no to a third does not settle that.
    held[0]!("lose");
    await expect(page.getByText(/^The correction may not be saved/)).toBeVisible();
    await startSave(3);
    held[2]!("refuse");
    await expect(ask(page).getByRole("alert")).toHaveText("Product not found");
    await ask(page).getByRole("button", { name: "Cancel" }).click();
    await form(page).getByRole("button", { name: "Cancel" }).click();
    await expect(warning).toBeVisible();
    // One that goes through ends it.
    await page.unroute(ADJUST);
    await fill(page, "7", { reason: "Found", quantity: "1" });
    await reviewIt(page);
    await save(page).click();
    await expect(corrected(page)).toBeVisible();
    await expect(warning).toHaveCount(0);
  });

  test("a clear no takes the mark of its own save away", async ({ page }) => {
    await signInAs(page, SUPERVISOR);
    await openDrawer(page, "7");
    await page.route(ADJUST, (route) =>
      route.fulfill({ status: 404, json: { code: "NOT_FOUND", message: "Product not found" } }),
    );
    await fill(page, "7", { reason: "Lost", quantity: "1" });
    await reviewIt(page);
    await save(page).click();
    await expect(ask(page).getByRole("alert")).toHaveText("Product not found");
    await ask(page).getByRole("button", { name: "Cancel" }).click();
    await form(page).getByRole("button", { name: "Cancel" }).click();
    await expect(form(page)).toHaveCount(0);
    await expect(drawer(page, "7").getByText(WARNING)).toHaveCount(0);
  });

  test("a new form after an unanswered one never says that nothing was saved", async ({ page }) => {
    await signInAs(page, SUPERVISOR);
    await openDrawer(page, "5");
    await loseAnswer(page);
    await fill(page, "5", { reason: "Lost", quantity: "1" });
    await reviewIt(page);
    await save(page).click();
    await expect(ask(page).getByRole("alert")).toBeVisible();
    await ask(page).getByRole("button", { name: "Cancel" }).click();
    await expect(drawer(page, "5").getByText(WARNING)).toBeVisible();
    await page.unroute(ADJUST);
    await fill(page, "5", { reason: "Lost", quantity: "2" });
    await reviewIt(page);
    await page.context().clearCookies();
    await save(page).click();
    const alert = ask(page).getByRole("alert");
    await expect(alert).toContainText("check the history before you save again");
    await expect(alert).not.toContainText(/nothing (was|is) saved/);
  });

  test("a refresh that finds the product archived or gone keeps the form", async ({ page }) => {
    await signInAs(page, SUPERVISOR);
    await openDrawer(page, "5");
    await fill(page, "5", { reason: "Lost", quantity: "1", note: "Typed with care" });
    const ITEM = `**/api/v1/stock/${ids[code("5")]}`;
    const reconnect = async () => {
      const read = page.waitForResponse(ITEM);
      await page.evaluate(() => {
        window.dispatchEvent(new Event("offline"));
        window.dispatchEvent(new Event("online"));
      });
      await read;
    };
    await page.route(ITEM, async (route) => {
      const res = await route.fetch();
      const item = (await res.json()) as object;
      await route.fulfill({ response: res, json: { ...item, postable: false } });
    });
    await reconnect();
    await expect(form(page).getByLabel(/^Note/)).toHaveValue("Typed with care");
    await page.unroute(ITEM);
    await page.route(ITEM, (route) =>
      route.fulfill({ status: 404, json: { code: "NOT_FOUND", message: "Product not found" } }),
    );
    await reconnect();
    await expect(form(page).getByLabel(/^Note/)).toHaveValue("Typed with care");
    // The server says no, in the question.
    await page.route(ADJUST, (route) =>
      route.fulfill({ status: 404, json: { code: "NOT_FOUND", message: "Product not found" } }),
    );
    await reviewIt(page);
    await save(page).click();
    await expect(ask(page).getByRole("alert")).toHaveText("Product not found");
    await ask(page).getByRole("button", { name: "Cancel" }).click();
    await form(page).getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByText("Not available")).toBeVisible();
  });

  test("someone who left is told in a toast, and stays where they went", async ({ page }) => {
    await signInAs(page, SUPERVISOR);
    // Links only: a full page load would end the request with the page.
    await go(page, "/settings");
    await page.locator("[data-slot=sidebar]").getByRole("link", { name: "Inventory" }).click();
    await page.getByRole("link", { name: "Stock", exact: true }).click();
    // Products has a search field too, so the address decides.
    await expect(page).toHaveURL(/\/inventory\/stock$/);
    await search(page, code("5"));
    await row(page, code("5")).click();
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(ADJUST, async (route) => {
      await held;
      await route.abort();
    });
    await fill(page, "5", { reason: "Lost", quantity: "5" });
    await reviewIt(page);
    const sent = page.waitForRequest(ADJUST);
    await save(page).click();
    await sent;
    await page.evaluate(() => window.history.go(-3));
    await expect(page).toHaveURL(/\/settings$/);
    release();
    await expect(
      page.getByText(
        "The correction may not be saved. Look at the product's history before you correct it again.",
      ),
    ).toBeVisible();
    await page.waitForTimeout(500);
    await expect(page).toHaveURL(/\/settings$/);
  });

  test("a session that ends keeps the form; closing it goes to sign in", async ({ page }) => {
    await signInAs(page, SUPERVISOR);
    await openDrawer(page, "5");
    await fill(page, "5", { reason: "Lost", quantity: "5", note: "Typed with care" });
    await page.context().clearCookies();
    const item = `/api/v1/stock/${ids[code("5")]}`;
    await reconnectRefused(page, [item, `${item}/movements`, "/api/v1/stock"]);
    await page.waitForTimeout(1_000);
    await expect(page).toHaveURL(/\/inventory\/stock/);
    await expect(form(page).getByLabel(/^Note/)).toHaveValue("Typed with care");
    await form(page).getByRole("button", { name: "Cancel" }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
  });

  test("Show more reaches the first entry, and a page that fails says so", async ({ page }) => {
    await signInAs(page, SUPERVISOR);
    for (let i = 1; i <= 2; i++) expect(await correctAside(page, "6", "add", i)).toBe(201);
    // The real server's pages, one entry long.
    const MOVES = /\/movements\?/;
    await page.route(MOVES, (route) =>
      route.continue({ url: route.request().url().replace("limit=50", "limit=1") }),
    );
    await openDrawer(page, "6");
    const more = page.getByRole("button", { name: "Show more" });
    await expect(history(page)).toHaveCount(1);
    await more.click();
    await expect(history(page)).toHaveCount(2);
    await page.unroute(MOVES);
    await page.route(MOVES, (route) =>
      route.fulfill({ status: 500, json: { code: "INTERNAL_ERROR", message: "Something broke" } }),
    );
    await more.click();
    await expect(page.getByText("The older entries could not be loaded.")).toBeVisible();
    await expect(history(page)).toHaveCount(2);
    await page.unroute(MOVES);
    await more.click();
    await expect(history(page)).toHaveText([/\+2/, /\+1/, /Opening stock\+40/]);
    await expect(more).toHaveCount(0);
  });

  test("the client admin sees the number, no history and no action; B's product is not available", async ({
    page,
  }) => {
    await signInAs(page, CLIENT_ADMIN);
    const asked: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes("/movements")) asked.push(r.url());
    });
    await openDrawer(page, "1");
    await expect(onHand(page, "1")).toHaveText("37");
    await expect(drawer(page, "1").getByText("History")).toHaveCount(0);
    await expect(correctButton(page, "1")).toHaveCount(0);
    for (const id of [ids[`${PREFIX}-B1`]!, crypto.randomUUID(), "junk"]) {
      await go(page, `/inventory/stock?sku=${id}`);
      await expect(
        page.getByRole("dialog", { name: "Stock" }).getByText("Not available"),
      ).toBeVisible();
    }
    expect(asked).toEqual([]);
  });

  test("from Opening stock, a counted product is corrected without losing what is typed", async ({
    page,
  }) => {
    await signInAs(page, SUPERVISOR);
    await openCount(page, `?q=${C}`);
    await quantity(page, code("8")).fill("8");
    await quantity(page, code("9")).fill("9");
    expect(await postAside(page, code("8"), 6)).toBe(201);
    await review(page).click();
    await confirm(page).click();
    await expect(row(page, code("8"))).toContainText(ON_RECORD);
    await row(page, code("8")).getByRole("button", { name: "Correct it" }).click();
    await expect(onHand(page, "8")).toHaveText("6");
    await correctButton(page, "8").click();
    await choose(page, "Reason", "Entry mistake");
    await choose(page, "Add or remove", "Add");
    await form(page).getByLabel("Quantity").fill("2");
    await reviewIt(page);
    await save(page).click();
    await expect(corrected(page)).toBeVisible();
    await expect(onHand(page, "8")).toHaveText("8");
    await page.keyboard.press("Escape");
    // Back on the page, as it was.
    await expect(page).toHaveURL(new RegExp(`/inventory/stock/opening\\?q=${C}$`));
    await expect(quantity(page, code("9"))).toHaveValue("9");
    await page.getByRole("button", { name: "Leave it out" }).click();
    await expect(totals(page)).toContainText("1 product, 9 units");
  });

  test("the operator, who can't correct, is shown the stock instead", async ({ page }) => {
    await signInAs(page, OPERATOR);
    await openCount(page, `?q=${C}`);
    await quantity(page, code("9")).fill("9");
    expect(await postAside(page, code("9"), 9)).toBe(201);
    await review(page).click();
    await confirm(page).click();
    await row(page, code("9")).getByRole("button", { name: "See its stock" }).click();
    await expect(onHand(page, "9")).toHaveText("9");
    await expect(correctButton(page, "9")).toHaveCount(0);
  });

  test("someone who left Opening stock is told where to look", async ({ page }) => {
    await signInAs(page, OPERATOR);
    await go(page, "/settings");
    await page.locator("[data-slot=sidebar]").getByRole("link", { name: "Inventory" }).click();
    await page.getByRole("link", { name: "Stock", exact: true }).click();
    await page.getByRole("link", { name: "Enter opening stock" }).click();
    await chooseA(page);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(POST, async (route) => {
      await held;
      await route.abort();
    });
    await quantity(page, "FIX-12").fill("12");
    await review(page).click();
    const sent = page.waitForRequest(POST);
    await confirm(page).click();
    await sent;
    await page.evaluate(() => window.history.go(-3));
    await expect(page).toHaveURL(/\/settings$/);
    release();
    await expect(
      page.getByText(
        "The opening stock may not be saved. Look at the Stock tab to see what was saved.",
      ),
    ).toBeVisible();
  });

  for (const theme of ["light", "dark"] as const) {
    for (const width of [1280, 390]) {
      test(`no serious axe issue in the drawer, form and question, ${theme} at ${width} px`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 844 });
        await page.addInitScript((t) => window.localStorage.setItem("theme", t), theme);
        await signInAs(page, SUPERVISOR);
        await openDrawer(page, "2");
        await expect(history(page).first()).toBeVisible();
        const fits = async () => {
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth),
          ).toBeLessThanOrEqual(width);
          expect(await seriousAxe(page)).toEqual([]);
        };
        await fits();
        await correctButton(page, "2").click();
        await reviewIt(page);
        await expect(form(page).getByRole("button", { name: "Review" })).toBeInViewport();
        await fits();
        await choose(page, "Reason", "Damaged");
        await form(page).getByLabel("Quantity").fill("1");
        await reviewIt(page);
        await expect(save(page)).toBeInViewport();
        await fits();
      });
    }
  }
});
