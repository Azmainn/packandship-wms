import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { seriousAxe } from "./axe";
import { acceptInvite, signInAs } from "./session";
import { readState } from "./stack";
import { ADMIN } from "./users";

// Spec 0022 AC-8 to AC-13: an admin connects a client's store, a supervisor matches its products,
// the admin disconnects it. No real shop is ever reached: every page of `myshopify.com` and the
// request that would read a shop's products are answered here, and the state after an approval is
// put into the database. Made up client, shop, keys and people only.
test.describe.configure({ mode: "serial" });

const NAME = "Sumac Goods";
const SHOP = "made-up-sumac.myshopify.com";
const STORE = "Sumac shop";
const SECRET = "made-up-client-secret-1";
const SUPERVISOR = "sumac.supervisor@example.com";
const PASSWORD = "sumac supervisor long passphrase 3";
const made = { client: "", store: "", sku: "", order: "" };

async function sql<T extends Record<string, unknown>>(text: string, params: unknown[]) {
  const { baseUrl, dbName } = readState();
  const url = new URL(baseUrl);
  url.pathname = `/${dbName}`;
  const db = new Client({ connectionString: url.toString() });
  await db.connect();
  try {
    return (await db.query<T>(text, params)).rows;
  } finally {
    await db.end();
  }
}
/** A JSON call from the page's own session, as the browser's code would make it. */
async function call(page: Page, path: string, body: object) {
  const res = await page.evaluate(
    async ([p, b]) => {
      const r = await fetch(p, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: b,
      });
      return { status: r.status, body: (await r.json()) as Record<string, unknown> };
    },
    [path, JSON.stringify(body)] as const,
  );
  expect(res.status, `${path}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
  return res.body;
}

/** Opens the client's drawer, and fails the test when anything asks a real shop. */
async function openClient(page: Page, person = ADMIN) {
  await page.route(/myshopify\.com/, (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>Approve the made up app</h1>" }),
  );
  await signInAs(page, person);
  await page.goto(`${person === ADMIN ? "/stores" : "/"}?client=${made.client}`);
  await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
}
const drawer = (page: Page) => page.getByRole("dialog", { name: NAME, exact: true });
const line = (page: Page) =>
  drawer(page)
    .getByRole("list", { name: "Stores" })
    .getByRole("listitem")
    .filter({ hasText: SHOP });
const pill = (page: Page) => line(page).locator("[data-slot=status-pill]");
const button = (page: Page, name: string) =>
  drawer(page).getByRole("button", { name, exact: true });
const connectForm = (page: Page) => page.getByRole("dialog", { name: `Connect ${STORE}` });
const products = (page: Page) => page.getByRole("dialog", { name: `Products of ${STORE}` });
const items = (page: Page) => products(page).getByRole("listitem");

test("setup: a client with a store, a product, an order and a supervisor", async ({
  page,
  browser,
}) => {
  await signInAs(page, ADMIN);
  made.client = String((await call(page, "/api/v1/clients", { name: NAME, code: "SUMAC" })).id);
  await call(page, `/api/v1/clients/${made.client}/activate`, {});
  const client = await call(page, `/api/v1/clients/${made.client}/stores`, {
    channel: "shopify",
    name: STORE,
    shopDomain: SHOP,
  });
  made.store = (client.stores as { id: string; shopDomain: string | null }[]).find(
    (store) => store.shopDomain === SHOP,
  )!.id;
  const sku = { clientId: made.client, sku: "SUM-MUG", name: "Sumac mug", weightOz: 5 };
  made.sku = String((await call(page, "/api/v1/skus", sku)).id);
  const { order } = await call(page, "/api/v1/orders", {
    clientId: made.client,
    shipTo: {},
    lines: [{ description: "Mug, blue", quantity: 1 }],
    allowIncomplete: true,
  });
  made.order = (order as { id: string }).id;
  const options = await page.evaluate(
    async () =>
      (await (await fetch("/api/v1/invites/options")).json()) as { warehouses: { id: string }[] },
  );
  await call(page, "/api/v1/invites", {
    name: "Sumac Supervisor",
    email: SUPERVISOR,
    role: "supervisor",
    warehouseIds: [options.warehouses[0]!.id],
  });
  const context = await browser.newContext();
  await acceptInvite(await context.newPage(), SUPERVISOR, PASSWORD);
  await context.close();
});

test("AC-8: the admin enters the two keys and lands on the shop's approval page", async ({
  page,
}) => {
  await openClient(page);
  await expect(pill(page)).toHaveText("Not connected");
  await button(page, `Connect ${STORE}`).click();
  const form = connectForm(page);
  await expect(form).toContainText("/api/v1/channels/shopify/callback");
  let puts = 0;
  page.on("request", (r) => void (r.method() === "PUT" && puts++));
  await form.getByRole("button", { name: "Continue to Shopify" }).click();
  await expect(form.getByLabel("Client ID")).toBeFocused();
  await expect(form.getByLabel("Client secret")).toHaveAttribute("aria-invalid", "true");
  expect(puts).toBe(0);

  await form.getByLabel("Client ID").fill("made-up-client-id");
  await form.getByLabel("Client secret").fill(SECRET);
  await expect(form.getByLabel("Client secret")).toHaveAttribute("type", "password");
  const answer = page.waitForResponse((r) => r.request().method() === "PUT");
  await form.getByRole("button", { name: "Continue to Shopify" }).click();
  expect((await answer).status()).toBe(200);
  await expect(page.getByRole("heading", { name: "Approve the made up app" })).toBeVisible();
  const url = new URL(page.url());
  expect([url.hostname, url.pathname]).toEqual([SHOP, "/admin/oauth/authorize"]);
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    client_id: "made-up-client-id",
    scope: "read_orders,read_products",
  });
  expect(url.searchParams.get("redirect_uri")).toMatch(/\/api\/v1\/channels\/shopify\/callback$/);
  expect(page.url()).not.toContain(SECRET);
  const [row] = await sql("select * from store_connections where store_id = $1", [made.store]);
  expect(JSON.stringify(row)).not.toContain(SECRET);
});

test("AC-9: a made up return is refused, and missing access is named", async ({ page }) => {
  await openClient(page);
  await page.goto("/api/v1/channels/shopify/callback?code=x&hmac=x&shop=x&state=x&timestamp=1");
  await expect(page.getByText("This approval was used before")).toBeVisible();
  await expect(page).toHaveURL(/\/stores$/);
  // A reason about a known client opens its drawer, and leaves the address.
  await page.goto(`/stores?client=${made.client}&connect=STATE_EXPIRED`);
  await expect(page.getByText("longer than 10 minutes")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/stores\\?client=${made.client}$`));
  await expect(pill(page)).toHaveText("Not connected");

  await sql(
    `update store_connections set last_error_code = 'SCOPES_MISSING', last_error_at = now(),
            granted_scopes = array['read_products'] where store_id = $1`,
    [made.store],
  );
  await page.reload();
  await expect(line(page)).toContainText("Access is missing: Orders.");
  await expect(button(page, `Connect ${STORE}`)).toBeVisible();
});

/** What an approval and one reading of the shop leave behind. */
async function connectInDatabase() {
  await sql(
    `update store_connections
        set access_token_enc = 'v1:x', access_token_expires_at = now() + interval '1 hour',
            refresh_token_enc = 'v1:x', refresh_token_expires_at = now() + interval '90 days',
            granted_scopes = array['read_orders', 'read_products'], connected_at = now(),
            connect_state_hash = null, connect_state_expires_at = null,
            last_error_code = null, last_error_at = null
      where store_id = $1`,
    [made.store],
  );
  await sql("update stores set status = 'active' where id = $1", [made.store]);
  await sql(
    `insert into sku_mappings (org_id, client_id, store_id, external_product_id,
                               external_variant_id, external_sku, title, last_seen_at)
     select org_id, client_id, id, 'p' || n, n::text, case n when 2 then 'BLUE-MUG' end,
            case n when 1 then 'Apron' else 'Mug / Blue' end, now()
       from stores, generate_series(1, 2) n where id = $1`,
    [made.store],
  );
  await sql(
    `insert into sync_runs (org_id, client_id, store_id, kind, status, seen, created, finished_at)
     select org_id, client_id, id, 'products', 'done', 2, 2, now() from stores where id = $1`,
    [made.store],
  );
  await sql("update orders set store_id = $1 where id = $2", [made.store, made.order]);
  await sql("update order_lines set external_variant_id = '2' where order_id = $1", [made.order]);
}

test("AC-13: a supervisor matches a product from Overview, and the open order gets it", async ({
  page,
}) => {
  await connectInDatabase();
  await openClient(page, SUPERVISOR);
  await expect(pill(page)).toHaveText("Active");
  // Matching is all a supervisor gets: no connection, no way to change the store.
  await expect(line(page).getByRole("button")).toHaveText(["Products"]);
  await button(page, `Products of ${STORE}`).click();
  // What an open order waits for comes first, though its title is later.
  await expect(items(page)).toHaveText([/^Mug \/ Blue/, /^Apron/]);
  await expect(items(page).first()).toContainText("1 open order waits for this");

  await items(page).first().getByRole("button", { name: "Match Mug / Blue" }).click();
  const search = products(page).getByRole("combobox", { name: "Search products" });
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("BLUE-MUG");
  await expect(products(page)).toContainText("Not in the catalog yet?");
  await search.fill("sumac");
  await products(page)
    .getByRole("option", { name: /Sumac mug/ })
    .click();
  await expect(page.getByText("Product matched. Open orders get it in a moment.")).toBeVisible();
  await expect(items(page)).toHaveText([/^Apron/]);
  await expect
    .poll(
      async () =>
        (await sql("select sku_id from order_lines where order_id = $1", [made.order]))[0]!.sku_id,
      { timeout: 20_000 },
    )
    .toBe(made.sku);

  await products(page).getByRole("combobox", { name: "Show" }).click();
  await page.getByRole("option", { name: "All products" }).click();
  const mug = items(page).filter({ hasText: "Mug / Blue" });
  await expect(mug).toContainText("Matched to SUM-MUG, Sumac mug");
  await mug.getByRole("button", { name: "Remove the match of Mug / Blue" }).click();
  await expect(
    page.getByText("Match removed. Orders already here keep their product."),
  ).toBeVisible();
  await expect(mug.getByRole("button", { name: "Match Mug / Blue" })).toBeVisible();
  // The order keeps what it has.
  const [kept] = await sql("select sku_id from order_lines where order_id = $1", [made.order]);
  expect(kept!.sku_id).toBe(made.sku);
});

test("AC-12: Refresh products asks for a reading, and a refusal is said", async ({ page }) => {
  await openClient(page);
  await button(page, `Products of ${STORE}`).click();
  await expect(products(page).getByRole("status").first()).toHaveText("2 products read.");
  const refresh = products(page).getByRole("button", { name: "Refresh products" });
  // Answered here: the real one would make the job ask the shop.
  let asked = 0;
  await page.route("**/mappings/refresh", (route) => {
    asked++;
    return asked === 1
      ? route.fulfill({ status: 202, json: {} })
      : route.fulfill({
          status: 409,
          json: { code: "SYNC_RUNNING", message: "This store is being read now." },
        });
  });
  const again = page.waitForResponse((r) => r.url().includes("/mappings?"));
  await refresh.click();
  await again;
  expect(asked).toBe(1);
  await refresh.click();
  await expect(page.getByText("This store is being read now.")).toBeVisible();
  // While a reading is on its way the button waits, and the list looks again by itself.
  const running = "update sync_runs set status = $2, finished_at = $3 where store_id = $1";
  await sql(running, [made.store, "running", null]);
  await page.reload();
  await button(page, `Products of ${STORE}`).click();
  await expect(products(page)).toContainText("Reading the store's products…");
  await sql(running, [made.store, "done", new Date()]);
  await expect(products(page)).toContainText("2 products read.");
});

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 390]) {
    test(`no serious axe issue in the store's screens, ${theme} at ${width} px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.addInitScript((t) => window.localStorage.setItem("theme", t), theme);
      const fits = async (name: string) => {
        const wide = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(wide).toBeLessThanOrEqual(width);
        expect(await seriousAxe(page), name).toEqual([]);
        if (process.env.STORE_CONNECT_SHOTS) {
          await page.screenshot({
            path: `${process.env.STORE_CONNECT_SHOTS}/${name}-${theme}-${width}.png`,
          });
        }
      };
      await openClient(page);
      await expect(button(page, `Disconnect ${STORE}`)).toBeVisible();
      await line(page).scrollIntoViewIfNeeded();
      await fits("drawer");
      await button(page, `Products of ${STORE}`).click();
      await expect(items(page)).toHaveCount(2);
      await fits("products");
      await items(page)
        .first()
        .getByRole("button", { name: /^Match/ })
        .click();
      await expect(products(page).getByRole("combobox", { name: "Search products" })).toBeVisible();
      await fits("picker");
    });
  }
}

test("AC-11: a disconnect asks first, keeps the orders, and the store can be connected again", async ({
  page,
}) => {
  await openClient(page);
  await button(page, `Disconnect ${STORE}`).click();
  const ask = page.getByRole("alertdialog", { name: `Disconnect ${STORE}?` });
  await expect(ask).toContainText("Its orders stay here");
  await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
  await ask.getByRole("button", { name: "Disconnect store" }).click();
  await expect(page.getByText("Store disconnected", { exact: true })).toBeVisible();
  await expect(pill(page)).toHaveText("Not connected");
  await expect(button(page, `Connect ${STORE}`)).toBeVisible();
  const [row] = await sql(
    "select access_token_enc, refresh_token_enc from store_connections where store_id = $1",
    [made.store],
  );
  expect(row).toEqual({ access_token_enc: null, refresh_token_enc: null });
  const [order] = await sql("select status from orders where id = $1", [made.order]);
  expect(order!.status).not.toBe("CANCELLED");
  await button(page, `Connect ${STORE}`).click();
  // The secret is never shown again.
  await expect(connectForm(page).getByLabel("Client secret")).toHaveValue("");
  // A toast that is fading out fails the contrast check; read the page once it has gone.
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 15_000 });
  expect(await seriousAxe(page)).toEqual([]);
});
