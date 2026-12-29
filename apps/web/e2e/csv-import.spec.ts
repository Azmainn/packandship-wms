import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { Client } from "pg";
import { seriousAxe } from "./axe";
import { acceptInvite, signInAs } from "./session";
import { readState } from "./stack";
import { ADMIN, OPERATOR } from "./users";

// Spec 0025 PR 2: the admin uploads a file with good and bad rows, reads what will happen, changes
// a column, takes the error file and starts the import; the orders are there once. Then a large
// file, a stop and a new start, an import that is gone, and who may do it. Its own client only.
// Made up people.
test.describe.configure({ mode: "serial" });

const CEDAR = { id: "", code: "CEDAR", name: "Cedar Imports" };
const OTHER = { id: "", code: "ELMWOOD", name: "Elmwood Imports" };
const CLIENT_ADMIN = "cedar.admin@example.com";
const PASSWORD = "cedar imports long passphrase 8";

const HEADER = "Order,Name,Address 1,City,State,ZIP,Country,Code,Quantity";
const row = (
  reference: string,
  { address = "1 Fernhollow St", sku = "CED-TEE", quantity = "2" } = {},
) => `${reference},Jane Marblewick,${address},Austin,TX,78701,,${sku},${quantity}`;
const csv = (...rows: string[]) => Buffer.from([HEADER, ...rows].join("\n"));
/** `Code` is not a name we know for the SKU, so the person has to choose it. */
const MIXED = csv(
  row("C-1"),
  row("C-1", { sku: "CED-MUG" }),
  row("C-2", { address: "" }),
  row("C-3", { sku: "NOPE" }),
  row("=C-4", { quantity: "" }),
);

const counts = (page: Page) =>
  page
    .getByRole("region", { name: "The file" })
    .locator("dl > div")
    .evaluateAll((all) =>
      all.map((el) => [
        el.querySelector("dt")!.textContent,
        Number(el.querySelector("dd span")!.textContent.replaceAll(",", "")),
      ]),
    );
const table = (page: Page) => page.getByRole("table", { name: "Rows of the file" });
const rows = (page: Page) => table(page).locator("[data-row-id]");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function sql(text: string, params: unknown[] = []) {
  const { baseUrl, dbName } = readState();
  const url = new URL(baseUrl);
  url.pathname = `/${dbName}`;
  const db = new Client({ connectionString: url.toString() });
  await db.connect();
  try {
    return (await db.query<Record<string, unknown>>(text, params)).rows;
  } finally {
    await db.end();
  }
}
const orderCount = async () =>
  (await sql("select count(*)::int as n from orders where client_id = $1", [CEDAR.id]))[0]!.n;

async function call(page: Page, method: string, path: string, body?: object) {
  const res = await page.evaluate(
    async ([m, p, b]) => {
      const r = await fetch(p, {
        method: m,
        headers: { "content-type": "application/json" },
        body: b,
      });
      return { status: r.status, body: (await r.json()) as Record<string, unknown> };
    },
    [method, path, body ? JSON.stringify(body) : null] as const,
  );
  expect(res.status, `${method} ${path}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
  return res.body;
}

async function openUpload(page: Page) {
  await page.goto("/orders");
  await page.getByRole("link", { name: "Import CSV" }).click();
  await expect(page).toHaveURL(/\/orders\/import$/);
  await expect(button(page, "Upload and check")).toBeEnabled();
}
async function chooseClient(page: Page, name: string) {
  await page.getByRole("combobox", { name: "Client" }).click();
  await page.getByRole("combobox", { name: "Search clients" }).fill(name);
  await page.getByRole("option", { name }).click();
}
async function upload(page: Page, buffer: Buffer, name = "orders.csv") {
  await page.getByLabel("File").setInputFiles({ name, mimeType: "text/csv", buffer });
  await button(page, "Upload and check").click();
}
async function uploaded(page: Page, buffer: Buffer, name?: string) {
  await upload(page, buffer, name);
  await expect(page).toHaveURL(/\/orders\/import\/[0-9a-f-]{36}$/);
  await expect(rows(page).first()).toBeVisible();
  return page.url().split("/").at(-1)!;
}
async function mapSku(page: Page) {
  await page.getByRole("combobox", { name: "SKU code (required)" }).click();
  await page.getByRole("option", { name: "Code", exact: true }).click();
}

// The next spec file starts on a Ready to ship tab with no order in it. Not through the API: the
// large file leaves 5,000 of them.
test.afterAll(async () => {
  await sql("update orders set status = 'CANCELLED' where client_id = any($1::uuid[])", [
    [CEDAR.id, OTHER.id].filter(Boolean),
  ]);
});

test("setup: two clients, products and a client admin", async ({ page, browser }) => {
  await signInAs(page, ADMIN);
  for (const client of [CEDAR, OTHER]) {
    const { code, name } = client;
    client.id = String((await call(page, "POST", "/api/v1/clients", { code, name })).id);
    await call(page, "POST", `/api/v1/clients/${client.id}/activate`);
  }
  await call(page, "PATCH", `/api/v1/clients/${CEDAR.id}`, { shippingOnly: true });
  for (const [sku, name] of [
    ["CED-TEE", "Cedar tee"],
    ["CED-MUG", "Cedar mug"],
  ]) {
    await call(page, "POST", "/api/v1/skus", { clientId: CEDAR.id, sku, name, weightOz: 10 });
  }
  await call(page, "POST", "/api/v1/invites", {
    name: "Cedar Person",
    email: CLIENT_ADMIN,
    role: "client_admin",
    clientIds: [CEDAR.id],
  });
  const context = await browser.newContext();
  await acceptInvite(await context.newPage(), CLIENT_ADMIN, PASSWORD, { needsTwoFactor: true });
  await context.close();
});

test("AC-1, AC-2: the form says what is missing or wrong, and the template is a file", async ({
  page,
}) => {
  await signInAs(page, ADMIN);
  await openUpload(page);
  await button(page, "Upload and check").click();
  await expect(page.getByText("Choose a client.")).toBeVisible();
  await expect(page.getByText("Choose a file.")).toBeVisible();
  await expect(page.getByText(/Dates are read month first/)).toBeVisible();
  expect(await seriousAxe(page)).toEqual([]);

  await chooseClient(page, CEDAR.name);
  for (const [file, text] of [
    [Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]), /CSV/],
    [Buffer.from(MIXED.toString().replaceAll(",", ";")), /separated by commas/],
    [Buffer.from(row("C-1")), /looks like a row of data/],
    [Buffer.alloc(5 * 1024 * 1024 + 1, "a"), /larger than 5 MB/],
  ] as const) {
    await upload(page, file);
    await expect(
      page.locator("form").getByText(text).and(page.locator("[role=alert], [id$=-error]")),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/orders\/import$/);
  }
  await page.route("**/api/v1/imports", (route) =>
    route.fulfill({ status: 429, json: { code: "TOO_MANY_UPLOADS", message: "x" } }),
  );
  await upload(page, MIXED);
  await expect(page.getByRole("alert").getByText(/Try again in a moment/)).toBeVisible();
  await page.unroute("**/api/v1/imports");
  expect(await sql("select 1 from import_jobs where client_id = $1", [CEDAR.id])).toEqual([]);

  const download = page.waitForEvent("download");
  await button(page, "Download template").click();
  const template = await download;
  expect(template.suggestedFilename()).toBe("orders-template.csv");
  expect(readFileSync(await template.path(), "utf8")).toContain("Order reference,Name,");
});

test("AC-2, AC-4, AC-8: the preview, a column chosen by hand and the error file", async ({
  page,
}) => {
  await signInAs(page, ADMIN);
  await openUpload(page);
  await chooseClient(page, CEDAR.name);
  await uploaded(page, MIXED);
  await expect(page.getByText("Choose a column for: SKU code.")).toBeVisible();
  await expect(button(page, "Start import")).toBeDisabled();
  await mapSku(page);
  await expect(button(page, "Start import")).toBeEnabled();
  expect(await counts(page)).toEqual([
    ["Ready", 2],
    ["Will wait", 2],
    ["Already imported", 0],
    ["Can't be read", 1],
  ]);
  await expect(page.getByText("Stock is checked after the import")).toBeVisible();
  await expect(rows(page).locator("td:nth-child(3)")).toHaveText([
    "Ready",
    "Ready",
    "Will wait",
    "Will wait",
    "Can't be read",
  ]);
  await expect(rows(page).nth(2)).toContainText("Address incomplete");
  await expect(rows(page).nth(4)).toContainText("The quantity is missing");
  // No cell of a customer is on the page.
  await expect(page.locator("main")).not.toContainText(/Marblewick|Fernhollow/);
  await page.getByRole("tab", { name: "Can't be read" }).click();
  await expect(rows(page)).toHaveCount(1);
  expect(await seriousAxe(page)).toEqual([]);

  const download = page.waitForEvent("download");
  await button(page, "Download error file").click();
  const lines = readFileSync(await (await download).path(), "utf8").split("\r\n");
  expect(lines).toEqual([
    `\ufeff${HEADER},Error`,
    "'=C-4,Jane Marblewick,1 Fernhollow St,Austin,TX,78701,,CED-TEE,,The quantity is missing",
    "",
  ]);

  // The narrowest phone: the page itself never scrolls sideways.
  await page.setViewportSize({ width: 390, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

test("AC-6, AC-7: the start shows its progress and ends with every order once", async ({
  page,
}) => {
  await signInAs(page, ADMIN);
  await openUpload(page);
  await chooseClient(page, CEDAR.name);
  // The same file gives the import that is there, with its columns.
  const id = await uploaded(page, MIXED);
  expect(await orderCount()).toBe(0);
  const sent = page.waitForRequest((r) => r.url().endsWith("/start"));
  await button(page, "Start import").click();
  expect((await sent).headers()["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
  await expect(page.getByText("The import is done.")).toBeVisible({ timeout: 45_000 });
  expect(await counts(page)).toEqual([
    ["Imported", 4],
    ["Already imported", 0],
    ["Can't be read", 1],
    ["Not tried yet", 0],
  ]);
  expect(await orderCount()).toBe(3);
  await expect(rows(page).locator("td:nth-child(3)")).toHaveText([
    "Imported",
    "Imported",
    "Imported",
    "Imported",
    "Can't be read",
  ]);
  const links = rows(page).getByRole("link");
  await expect(links).toHaveCount(4);
  const number = (await links.first().textContent())!;
  await links.first().click();
  await expect(
    page.locator("[data-slot=detail-drawer]").getByRole("heading", { level: 2 }),
  ).toHaveText(number);
  await page.goto("/orders");
  await expect(page.getByRole("table", { name: "Orders" })).toContainText(number);

  // Once more: the page shows what was done, and offers no start.
  await openUpload(page);
  await chooseClient(page, CEDAR.name);
  expect(await uploaded(page, MIXED)).toBe(id);
  await expect(page.getByText("This file was uploaded before. Here it is.")).toBeVisible();
  await expect(button(page, "Start import")).toHaveCount(0);
  // Another file with the same orders: skipped, never made twice.
  await openUpload(page);
  await chooseClient(page, CEDAR.name);
  await uploaded(page, csv(row("C-1"), row("C-9")));
  expect(await counts(page)).toMatchObject([
    ["Ready", 1],
    ["Will wait", 0],
    ["Already imported", 1],
    ["Can't be read", 0],
  ]);
  await button(page, "Start import").click();
  await expect(page.getByText("The import is done.")).toBeVisible({ timeout: 45_000 });
  expect(await orderCount()).toBe(4);
});

test("a 5 MB file with 5,000 rows passes the web app's proxy, is read and can be imported", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await signInAs(page, ADMIN);
  await openUpload(page);
  await chooseClient(page, CEDAR.name);
  const max = 5 * 1024 * 1024;
  const text = `${HEADER},Note\n`;
  // One order for each row, the most work a file can hold.
  const lines = Array.from({ length: 5_000 }, (_, i) => `${row(`BIG-${i}`)},`);
  const size = Buffer.byteLength(text + lines.join("\n"));
  const pad = Math.floor((max - size) / lines.length);
  const body = text + lines.map((line) => line + "x".repeat(pad)).join("\n");
  const file = Buffer.from(body + "\n".repeat(max - Buffer.byteLength(body)));
  expect(file.byteLength).toBe(max);
  await uploaded(page, file, "big.csv");
  // Another header than last time, so the column is chosen again.
  await mapSku(page);
  await expect(button(page, "Start import")).toBeEnabled({ timeout: 30_000 });
  expect(await counts(page)).toMatchObject([
    ["Ready", 5_000],
    ["Will wait", 0],
    ["Already imported", 0],
    ["Can't be read", 0],
  ]);
  const before = Number(await orderCount());
  await button(page, "Start import").click();
  const progress = page.getByRole("progressbar", { name: "Import progress" });
  await expect(progress).toBeVisible();
  await expect
    .poll(async () => Number(await progress.getAttribute("aria-valuenow")), { timeout: 60_000 })
    .toBeGreaterThan(0);
  await expect(page.getByText("The import is done.")).toBeVisible({ timeout: 180_000 });
  expect(Number(await orderCount())).toBe(before + 5_000);
});

test("AC-9, AC-10: a failed import can start again; one whose rows are gone says so", async ({
  page,
}) => {
  await signInAs(page, ADMIN);
  await openUpload(page);
  await chooseClient(page, CEDAR.name);
  const id = await uploaded(page, csv(row("F-1"), row("F-2", { quantity: "0" })));
  await mapSku(page);
  await expect(button(page, "Start import")).toBeEnabled();
  await sql(
    "update import_jobs set status = 'failed', error_code = 'INTERNAL_ERROR', finished_at = now() where id = $1",
    [id],
  );
  await page.reload();
  await expect(page.getByRole("alert").getByText(/went wrong on our side/)).toBeVisible();
  await button(page, "Start again").click();
  await expect(page.getByText("The import is done.")).toBeVisible({ timeout: 45_000 });

  // The rows go while the page is open: the refusal is told, and no file is saved.
  await sql("update import_rows set cells_enc = null, order_ref = null where job_id = $1", [id]);
  await sql(
    "update import_jobs set purged_at = now(), file_name = '', header = '[]' where id = $1",
    [id],
  );
  let saved = 0;
  page.on("download", () => saved++);
  await button(page, "Download error file").click();
  await expect(page.locator("[data-sonner-toast]")).toContainText("deleted after 30 days");
  expect(saved).toBe(0);
  await page.reload();
  await expect(page.getByText(/were deleted 30 days after the upload/)).toBeVisible();
  await expect(button(page, "Download error file")).toHaveCount(0);
  await expect(table(page)).toHaveCount(0);
});

test("AC-11: a client admin sees only their own client; an operator has no import", async ({
  page,
}) => {
  await signInAs(page, ADMIN);
  await openUpload(page);
  await chooseClient(page, OTHER.name);
  const foreign = await uploaded(page, csv(row("O-1")));

  await signInAs(page, CLIENT_ADMIN);
  await openUpload(page);
  await expect(page.getByRole("combobox", { name: "Client" })).toHaveCount(0);
  await expect(page.locator("form")).toContainText(CEDAR.name);
  const own = await uploaded(page, csv(row("CA-1")));
  await page.goto(`/orders/import/${foreign}`);
  await expect(page.getByText("This import is not available")).toBeVisible();
  await page.goto("/orders/import/not-an-id");
  await expect(page.getByText("This import is not available")).toBeVisible();

  await signInAs(page, OPERATOR);
  await page.goto("/orders");
  await expect(page.getByRole("table", { name: "Orders" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Import CSV" })).toHaveCount(0);
  for (const path of ["/orders/import", `/orders/import/${own}`]) {
    expect((await page.goto(path))!.status(), path).toBe(404);
  }
});
