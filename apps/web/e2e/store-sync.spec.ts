import { expect, type Page, test } from "@playwright/test";
import { Client } from "pg";
import { seriousAxe } from "./axe";
import { acceptInvite, signInAs } from "./session";
import { readState } from "./stack";
import { ADMIN, CLIENT_ADMIN, OPERATOR } from "./users";

// Spec 0026, PR 2: "Sync orders" on the Orders page (AC-13), "Needs attention" on Overview and a
// store's last sync in its row (AC-15), per role (AC-17). No real shop is ever reached: a start
// that would make the job read one is answered here, and what a sync leaves behind is put into the
// database. The answers that start nothing are the API's own. Made up clients, shops and people.
test.describe.configure({ mode: "serial" });

const NAME = "Juniper Goods";
const STORE = "Juniper shop";
const SUPERVISOR = "juniper.supervisor@example.com";
const FINANCE = "juniper.finance@example.com";
const CLIENT_VIEWER = "juniper.viewer@example.com";
const PASSWORD = "juniper sync long passphrase 6";
const STATUS = "**/api/v1/stores/sync*";
const LIST = "**/api/v1/exceptions*";
const made = { client: "", store: "", bare: "", order: "", number: "" };

async function sql<T extends Record<string, unknown>>(text: string, params: unknown[] = []) {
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
const statusOf = (page: Page, method: string, path: string) =>
  page.evaluate(async ([m, p]) => (await fetch(p, { method: m })).status, [method, path] as const);

/** Opens a page as this person, the sidebar on this client, or on none. */
async function open(page: Page, person: string, path: string, clientId = made.client) {
  await signInAs(page, person);
  const url = new URL(page.url()).origin;
  await page.context().addCookies([{ name: "pns_client", value: clientId, url }]);
  await page.goto(path);
  await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
}
const openOrders = (page: Page, person = ADMIN, clientId = made.client) =>
  open(page, person, "/orders?tab=all", clientId);
const listed = (page: Page) =>
  expect(page.locator("table[aria-label=Orders]")).not.toHaveAttribute("aria-busy", "true");

const bar = (page: Page) => page.locator("[data-slot=title-bar]");
const syncButton = (page: Page) => bar(page).getByRole("button", { name: "Sync orders" });
const lastSynced = (page: Page) => page.getByTestId("last-synced");
const toastOf = (page: Page, text: string) =>
  page.locator("[data-sonner-toast]").filter({ hasText: text });

const attention = (page: Page) => page.getByTestId("needs-attention");
const rowOf = (page: Page, title: string) =>
  attention(page).getByRole("listitem").filter({ hasText: title });
const doneButton = (page: Page, title: string) =>
  rowOf(page, title).getByRole("button", { name: /^Mark as done/ });

const setSynced = (at: string | null, polled: string | null = null) =>
  sql(
    `with c as (update store_connections set last_poll_at = $3 where store_id = $1)
     update stores set last_synced_at = $2 where id = $1`,
    [made.store, at, polled],
  );
/** One open row of the list, as the jobs leave it. */
const addException = (
  kind: string,
  {
    errorCode,
    sourceRef,
    order = false,
  }: { errorCode: string; sourceRef: string; order?: boolean },
  times = 1,
) =>
  sql(
    `insert into exceptions (org_id, client_id, store_id, kind, source_ref, details, order_id,
                             first_seen_at, last_seen_at, times_seen)
     select org_id, client_id, id, $2, $3, jsonb_build_object('errorCode', $4::text), $5,
            '2027-01-01T09:00:00Z', now(), $6
       from stores where id = $1`,
    [made.store, kind, sourceRef, errorCode, order ? made.order : null, times],
  );
const clearExceptions = () =>
  sql("update exceptions set resolved_at = now() where store_id = $1 and resolved_at is null", [
    made.store,
  ]);
async function addRun(kind: string, status: "running" | "failed" | "done", errorCode?: string) {
  const [run] = await sql<{ id: string }>(
    `insert into sync_runs (org_id, client_id, store_id, kind, status, error_code, finished_at)
     select org_id, client_id, id, $2, $3::text, $4,
            case $3::text when 'running' then null else now() end
       from stores where id = $1 returning id`,
    [made.store, kind, status, errorCode ?? null],
  );
  return run!.id;
}

test.afterAll(async () => {
  if (!made.store) return;
  await clearExceptions();
  await sql("update stores set status = 'paused' where id = $1", [made.store]);
});

test("setup: a connected store, an order, and people of the other roles", async ({
  page,
  browser,
}) => {
  await signInAs(page, ADMIN);
  made.client = String((await call(page, "/api/v1/clients", { name: NAME, code: "JUNIPER" })).id);
  made.bare = String(
    (await call(page, "/api/v1/clients", { name: "Larch Goods", code: "LARCHNO" })).id,
  );
  await call(page, `/api/v1/clients/${made.client}/activate`, {});
  const client = await call(page, `/api/v1/clients/${made.client}/stores`, {
    channel: "shopify",
    name: STORE,
    shopDomain: "made-up-juniper.myshopify.com",
  });
  made.store = (client.stores as { id: string; name: string }[]).find((s) => s.name === STORE)!.id;
  const order = (
    await call(page, "/api/v1/orders", {
      clientId: made.client,
      shipTo: {},
      lines: [{ description: "Juniper mug", quantity: 1 }],
      allowIncomplete: true,
    })
  ).order as { id: string; number: string };
  made.order = order.id;
  made.number = order.number;
  const options = await page.evaluate(
    async () =>
      (await (await fetch("/api/v1/invites/options")).json()) as { warehouses: { id: string }[] },
  );
  const people = [
    { email: SUPERVISOR, role: "supervisor", warehouseIds: [options.warehouses[0]!.id] },
    { email: FINANCE, role: "finance" },
    { email: CLIENT_VIEWER, role: "client_viewer", clientIds: [made.client] },
  ];
  for (const person of people) {
    await call(page, "/api/v1/invites", { name: "Juniper Person", ...person });
    const context = await browser.newContext();
    await acceptInvite(await context.newPage(), person.email, PASSWORD, {
      needsTwoFactor: person.role === "finance",
    });
    await context.close();
  }
});

test("AC-13: without a connected store there is no Sync orders", async ({ page }) => {
  const answered = page.waitForResponse(STATUS);
  await openOrders(page);
  expect(await (await answered).json()).toMatchObject({ connectedStores: 0 });
  await listed(page);
  await expect(bar(page).getByRole("link", { name: "Import CSV" })).toBeVisible();
  await expect(syncButton(page)).toHaveCount(0);
  await expect(lastSynced(page)).toHaveCount(0);
});

test("AC-13: it is a secondary button left of Import CSV, for a client with a store", async ({
  page,
}) => {
  // What an approval leaves behind. The tokens are no tokens.
  await sql(
    `insert into store_connections (org_id, client_id, store_id, app_client_id,
        app_secret_enc, access_token_enc, access_token_expires_at, refresh_token_enc,
        refresh_token_expires_at, granted_scopes, connected_at)
     select org_id, client_id, id, 'made-up-client-id', 'v1:x', 'v1:x', now() + interval '1 hour',
            'v1:x', now() + interval '90 days', array['read_orders', 'read_products'], now()
       from stores where id = $1`,
    [made.store],
  );
  await sql("update stores set status = 'active' where id = $1", [made.store]);
  await openOrders(page);
  await expect(lastSynced(page)).toHaveText("Not synced yet");
  await expect(syncButton(page)).toHaveAttribute("data-variant", "secondary");
  // The menu button of a phone is in the bar too, hidden at this width.
  await expect(bar(page).locator("[data-slot=button]:visible")).toHaveText([
    "Sync orders",
    "Import CSV",
    "New order",
  ]);

  await setSynced("2027-01-01T12:00:00Z");
  await page.reload();
  await expect(lastSynced(page)).toHaveText(/^Last synced (Jan 1|Dec 31|Jan 2), 202[67], \d/);
  // The sidebar's pick narrows it: this client has no connected store.
  await openOrders(page, ADMIN, made.bare);
  await listed(page);
  await expect(syncButton(page)).toHaveCount(0);
});

test("AC-13: it syncs the picked client, and the time and the list follow", async ({ page }) => {
  await openOrders(page);
  await listed(page);
  const before = await lastSynced(page).textContent();
  const asked: unknown[] = [];
  await page.route(STATUS, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    asked.push(route.request().postDataJSON());
    await route.fulfill({
      json: {
        stores: [{ storeId: made.store, clientId: made.client, name: STORE, result: "started" }],
      },
    });
  });
  await syncButton(page).click();
  await expect(toastOf(page, `Sync started for ${STORE}.`)).toBeVisible();
  expect(asked).toEqual([{ clientId: made.client }]);
  await expect(lastSynced(page)).toHaveText(before!);
  // The sync ends: the time moves by itself, and the orders are read again.
  const again = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/v1/orders" && r.request().method() === "GET",
    { timeout: 15_000 },
  );
  await setSynced(new Date().toISOString());
  expect((await again).ok()).toBe(true);
  await expect(lastSynced(page)).not.toHaveText(before!);
});

test("AC-13: a store that was just checked, or is being synced, is left out and said so", async ({
  page,
}) => {
  await openOrders(page);
  // Both are the API's own answers, and neither starts anything.
  await setSynced("2027-01-01T12:00:00Z", new Date().toISOString());
  await syncButton(page).click();
  await expect(
    toastOf(page, `${STORE} was checked in the last minute and left out.`),
  ).toBeVisible();
  const run = await addRun("poll", "running");
  await syncButton(page).click();
  await expect(toastOf(page, `${STORE} is being synced already.`)).toBeVisible();
  expect(
    await sql("select id from sync_runs where store_id = $1 and kind = 'manual'", [made.store]),
  ).toEqual([]);
  await sql("delete from sync_runs where id = $1", [run]);
});

test("AC-13: a supervisor without a pick syncs all in scope, and a failure is said", async ({
  page,
}) => {
  await openOrders(page, SUPERVISOR, "");
  const asked: unknown[] = [];
  await page.route(STATUS, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    asked.push(route.request().postDataJSON());
    await route.fulfill({
      status: 500,
      json: { code: "INTERNAL", message: "Something went wrong. Try again." },
    });
  });
  await syncButton(page).click();
  await expect(toastOf(page, "Something went wrong. Try again.")).toBeVisible();
  // Never sent again by itself, and ready for another try.
  expect(asked).toEqual([{}]);
  await expect(syncButton(page)).not.toHaveAttribute("aria-busy", "true");
});

test("AC-15: nothing to look at is said, and a list that fails offers a retry", async ({
  page,
}) => {
  await page.route(LIST, (route) =>
    route.fulfill({ status: 500, json: { code: "INTERNAL", message: "Not today." } }),
  );
  await open(page, SUPERVISOR, "/");
  await expect(attention(page).getByRole("alert")).toContainText("Not today.");
  await page.unroute(LIST);
  await attention(page).getByRole("button", { name: "Retry" }).click();
  await expect(attention(page)).toContainText("Nothing needs attention right now.");
});

test("AC-15: each open problem is in plain words, with where, when and how often", async ({
  page,
}) => {
  await setSynced("2027-01-01T12:00:00Z");
  await addException("store_sync_failed", { errorCode: "UNAVAILABLE", sourceRef: "sync" }, 3);
  await addException("store_disconnected", { errorCode: "TOKEN_REFUSED", sourceRef: made.store });
  await addException("order_unreadable", { errorCode: "BAD_INPUT", sourceRef: "990001" });
  await addException("webhook_dead", { errorCode: "INTERNAL", sourceRef: "990002" });
  await addException("items_changed_in_store", {
    errorCode: "ITEMS_CHANGED",
    sourceRef: "990003",
    order: true,
  });
  // Without a pick or with another client picked: a problem is never hidden.
  await open(page, ADMIN, "/", made.bare);
  await expect(attention(page).getByRole("heading", { name: "Needs attention" })).toBeVisible();
  await expect(attention(page).getByRole("listitem")).toHaveCount(5);
  const failed = rowOf(page, "Orders could not be synced");
  await expect(failed).toContainText(`${STORE}, ${NAME}`);
  await expect(failed).toContainText("Shopify did not answer. Clears after the next good sync.");
  await expect(failed.locator("dl > div")).toHaveText([
    /^First seen\s*\w+ \d+, 202\d, /,
    /^Last seen\s*\w+ \d+, 202\d, /,
    /^Seen\s*3 times$/,
    /^Last good sync\s*\w+ \d+, 202\d, /,
  ]);
  await expect(rowOf(page, "An order could not be read")).toContainText("990001");
  await expect(rowOf(page, "Store disconnected")).toContainText("once");
  // These two end by themselves once the store works again.
  for (const title of ["Orders could not be synced", "Store disconnected"]) {
    await expect(doneButton(page, title)).toHaveCount(0);
  }
  await expect(attention(page)).not.toContainText(/[A-Z]+_[A-Z]+/);
  await rowOf(page, "Items changed in the store")
    .getByRole("link", { name: `order ${made.number}` })
    .click();
  await expect(
    page.locator("[data-slot=detail-drawer]").getByRole("heading", { level: 2 }),
  ).toHaveText(made.number);
});

test("AC-15: a supervisor marks as done the three kinds that no run resolves", async ({ page }) => {
  await open(page, SUPERVISOR, "/");
  await expect(attention(page).getByRole("listitem")).toHaveCount(5);
  // A refusal keeps the row, and the button for another try.
  await page.route("**/resolve", (route) =>
    route.fulfill({ status: 500, json: { code: "INTERNAL", message: "Not saved." } }),
  );
  await doneButton(page, "An order could not be read").click();
  await expect(toastOf(page, "Not saved.")).toBeVisible();
  await page.unroute("**/resolve");
  let left = 5;
  for (const title of [
    "An order could not be read",
    "A message from the store could not be handled",
    "Items changed in the store",
  ]) {
    await doneButton(page, title).click();
    await expect(rowOf(page, title)).toHaveCount(0);
    await expect(attention(page).getByRole("listitem")).toHaveCount(--left);
    await expect(attention(page).getByRole("heading")).toBeFocused();
  }
  const rows = await sql<{ kind: string; email: string }>(
    `select e.kind, u.email from exceptions e join users u on u.id = e.resolved_by
      where e.store_id = $1 order by e.kind`,
    [made.store],
  );
  expect(rows).toEqual(
    ["items_changed_in_store", "order_unreadable", "webhook_dead"].map((kind) => ({
      kind,
      email: SUPERVISOR,
    })),
  );
  await page.reload();
  await expect(attention(page).getByRole("listitem")).toHaveCount(2);
});

test("AC-15: a long list goes page by page", async ({ page }) => {
  await clearExceptions();
  await sql(
    `insert into exceptions (org_id, client_id, store_id, kind, source_ref, last_seen_at)
     select org_id, client_id, id, 'order_unreadable', 'long-' || n, now() - n * interval '1 minute'
       from stores, generate_series(1, 51) n where id = $1`,
    [made.store],
  );
  await open(page, ADMIN, "/");
  await expect(attention(page).getByRole("listitem")).toHaveCount(50);
  await attention(page).getByRole("button", { name: "Next" }).click();
  await expect(attention(page).getByRole("listitem")).toHaveCount(1);
  await expect(attention(page)).toContainText("long-51");
  // The last one of a later page: the page before is one click away.
  await doneButton(page, "An order could not be read").click();
  await expect(attention(page)).toContainText("Nothing more on this page.");
  await attention(page).getByRole("button", { name: "Previous" }).click();
  await expect(attention(page).getByRole("listitem")).toHaveCount(50);
  await clearExceptions();
});

const drawer = (page: Page) => page.getByRole("dialog", { name: NAME, exact: true });
const storeRow = (page: Page) =>
  drawer(page)
    .getByRole("list", { name: "Stores" })
    .getByRole("listitem")
    .filter({ hasText: STORE });

test("AC-15: the store row shows the last sync, that one runs, and why one failed", async ({
  page,
}) => {
  await addRun("poll", "failed", "BLOCKED");
  // A reading of another kind says nothing about the sync.
  await addRun("products", "done");
  await open(page, ADMIN, `/stores?client=${made.client}`);
  await expect(storeRow(page)).toContainText(/Last sync: \w+ \d+, 202\d, /);
  await expect(storeRow(page)).toContainText("Active");
  await expect(storeRow(page)).toContainText("The last sync failed. Shopify blocked our server.");

  await setSynced(null);
  const run = await addRun("manual", "running");
  await page.reload();
  await expect(storeRow(page)).toContainText("Syncing now…");
  await expect(storeRow(page)).toContainText("Last sync: Never");
  // It ends: the state goes away and the time is read again, with nobody touching the page.
  await sql("update sync_runs set status = 'done', finished_at = now() where id = $1", [run]);
  await setSynced(new Date().toISOString());
  await expect(storeRow(page)).not.toContainText("Syncing now…");
  await expect(storeRow(page)).toContainText(/Last sync: \w+ \d+, 202\d, /);
  await expect(storeRow(page)).not.toContainText("failed");
});

test("AC-15: a supervisor's store row has the time, and asks for no runs", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/sync-runs")) asked.push(r.url());
  });
  await open(page, SUPERVISOR, `/?client=${made.client}`);
  await expect(storeRow(page)).toContainText(/Last sync: \w+ \d+, 202\d, /);
  expect(asked).toEqual([]);
});

test("AC-17: operators, finance and client roles see neither, and the API refuses them", async ({
  page,
}) => {
  await addException("store_sync_failed", { errorCode: "UNAVAILABLE", sourceRef: "sync" });
  const asked: string[] = [];
  page.on("request", (r) => {
    if (/\/api\/v1\/(stores\/sync|exceptions)/.test(r.url())) asked.push(r.url());
  });
  for (const person of [OPERATOR, FINANCE, CLIENT_VIEWER, CLIENT_ADMIN]) {
    await open(page, person, "/");
    // Loaded: whatever this page asks for at its start was asked.
    await expect(page.getByTestId("your-clients").getByRole("table")).not.toHaveAttribute(
      "aria-busy",
      "true",
    );
    await expect(page.getByText("Needs attention"), person).toHaveCount(0);
    await page.goto("/orders?tab=all");
    await listed(page);
    await expect(page.getByRole("button", { name: "Sync orders" }), person).toHaveCount(0);
    await expect(lastSynced(page), person).toHaveCount(0);
    expect(asked, `${person} asks for nothing`).toEqual([]);
    for (const [method, path] of [
      ["GET", "/api/v1/stores/sync"],
      ["POST", "/api/v1/stores/sync"],
      ["GET", "/api/v1/exceptions"],
      ["POST", `/api/v1/exceptions/${made.store}/resolve`],
    ] as const) {
      expect(await statusOf(page, method, path), `${person} ${method} ${path}`).toBe(403);
    }
    asked.length = 0;
  }
});

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 768, 390]) {
    test(`both screens fit and have no serious axe issue, ${theme} at ${width} px`, async ({
      page,
    }) => {
      await clearExceptions();
      await addException("store_sync_failed", { errorCode: "BLOCKED", sourceRef: "sync" }, 12);
      await addException("items_changed_in_store", {
        errorCode: "ITEMS_AND_ADDRESS_CHANGED",
        sourceRef: "990004",
        order: true,
      });
      await page.setViewportSize({ width, height: 844 });
      await page.addInitScript((t) => window.localStorage.setItem("theme", t), theme);
      const fits = async (name: string) => {
        const wide = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(wide, name).toBeLessThanOrEqual(width);
        expect(await seriousAxe(page), name).toEqual([]);
        if (process.env.STORE_SYNC_SHOTS) {
          await page.screenshot({
            path: `${process.env.STORE_SYNC_SHOTS}/${name}-${theme}-${width}.png`,
          });
        }
      };
      await open(page, ADMIN, "/");
      await expect(attention(page).getByRole("listitem")).toHaveCount(2);
      await fits("attention");
      await openOrders(page);
      await listed(page);
      await expect(syncButton(page)).toBeInViewport({ ratio: 1 });
      await expect(lastSynced(page)).toBeInViewport({ ratio: 1 });
      await expect(bar(page).getByRole("heading", { name: "Orders" })).toBeInViewport();
      await fits("orders");
    });
  }
}
