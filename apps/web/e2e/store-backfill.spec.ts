import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { seriousAxe } from "./axe";
import { acceptInvite, signInAs } from "./session";
import { readState } from "./stack";
import { ADMIN } from "./users";

// Spec 0022 AC-14: an admin asks for a store's open orders from a day and watches how it goes.
// No real shop is ever reached: a start that would make the job read one is answered here, and the
// runs are put into the database. The API's own refusals are real. Made up client, shop and people.
test.describe.configure({ mode: "serial" });

const NAME = "Cedar Goods";
const STORE = "Cedar shop";
const SUPERVISOR = "cedar.supervisor@example.com";
const PASSWORD = "cedar supervisor long passphrase 4";
const made = { client: "", store: "" };
const day = (daysBack: number) =>
  new Date(Date.now() - daysBack * 86_400_000).toISOString().slice(0, 10);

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

const COUNTS = ["seen", "created", "already_there", "skipped", "refused", "unreadable"] as const;
type Counts = Partial<Record<(typeof COUNTS)[number], number>>;
/** A run of a backfill, as the API and the job leave it. */
async function addRun(from: string, status: "running" | "done" | "failed", counts: Counts = {}) {
  const [row] = await sql<{ id: string }>(
    `insert into sync_runs (org_id, client_id, store_id, kind, status, from_date, ${COUNTS.join(", ")},
                            error_code, finished_at)
     select org_id, client_id, id, 'backfill', $2::text, $3::date, $4, $5, $6, $7, $8, $9,
            case $2::text when 'failed' then 'STORE_NOT_ACTIVE' end,
            case $2::text when 'running' then null else now() end
       from stores where id = $1 returning id`,
    [made.store, status, from, ...COUNTS.map((name) => counts[name] ?? 0)],
  );
  return row!.id;
}

async function openClient(page: Page, person = ADMIN) {
  await signInAs(page, person);
  await page.goto(`${person === ADMIN ? "/stores" : "/"}?client=${made.client}`);
  await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
}
const drawer = (page: Page) => page.getByRole("dialog", { name: NAME, exact: true });
const opener = (page: Page) =>
  drawer(page).getByRole("button", { name: `Import orders of ${STORE}`, exact: true });
const form = (page: Page) => page.getByRole("dialog", { name: `Import orders of ${STORE}` });
const from = (page: Page) => form(page).getByLabel("Orders placed from");
const submit = (page: Page) => form(page).getByRole("button", { name: "Import orders" });
const counts = (page: Page) => form(page).locator("dl > div");

async function openImport(page: Page) {
  await openClient(page);
  await opener(page).click();
  await expect(form(page)).toBeVisible();
}

test("setup: a connected store and a supervisor", async ({ page, browser }) => {
  await signInAs(page, ADMIN);
  made.client = String((await call(page, "/api/v1/clients", { name: NAME, code: "CEDAR" })).id);
  await call(page, `/api/v1/clients/${made.client}/activate`, {});
  const client = await call(page, `/api/v1/clients/${made.client}/stores`, {
    channel: "shopify",
    name: STORE,
    shopDomain: "made-up-cedar.myshopify.com",
  });
  made.store = (client.stores as { id: string; name: string }[]).find((s) => s.name === STORE)!.id;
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
  const options = await page.evaluate(
    async () =>
      (await (await fetch("/api/v1/invites/options")).json()) as { warehouses: { id: string }[] },
  );
  await call(page, "/api/v1/invites", {
    name: "Cedar Supervisor",
    email: SUPERVISOR,
    role: "supervisor",
    warehouseIds: [options.warehouses[0]!.id],
  });
  const context = await browser.newContext();
  await acceptInvite(await context.newPage(), SUPERVISOR, PASSWORD);
  await context.close();
});

test("AC-14: the day is asked for, and a refused day is said at its field", async ({ page }) => {
  await openImport(page);
  await expect(form(page).getByRole("status")).toHaveText("No orders were imported yet.");
  await expect(form(page)).toContainText("At most 59 days ago.");
  await submit(page).click();
  await expect(form(page)).toContainText("Pick a day.");
  await expect(from(page)).toBeFocused();
  await expect(from(page)).toHaveAttribute("aria-invalid", "true");
  // Both of these are the API's own answers.
  for (const [value, text] of [
    [day(70), "Pick a day in the last 59 days."],
    [day(-3), "Pick today or an earlier day."],
  ] as const) {
    await from(page).fill(value);
    await submit(page).click();
    await expect(form(page)).toContainText(text);
    await expect(from(page)).toBeFocused();
  }
  expect(await sql("select id from sync_runs where store_id = $1", [made.store])).toEqual([]);
});

test("AC-14: an import starts, its counts grow while it works, and it says when it is done", async ({
  page,
}) => {
  await openImport(page);
  const asked: unknown[] = [];
  let run = "";
  await page.route("**/backfill", async (route) => {
    asked.push(route.request().postDataJSON());
    run = await addRun(day(5), "running");
    await route.fulfill({
      status: 201,
      json: {
        id: run,
        kind: "backfill",
        status: "running",
        from: day(5),
        ...{ seen: 0, created: 0, alreadyThere: 0, skipped: 0, refused: 0, unreadable: 0 },
        startedAt: new Date().toISOString(),
        finishedAt: null,
        errorCode: null,
      },
    });
  });
  await from(page).fill(day(5));
  await submit(page).click();
  await expect(page.getByText("Import started. You can close this window.")).toBeVisible();
  expect(asked).toEqual([{ from: day(5) }]);
  await expect(form(page).getByRole("status")).toHaveText("Importing orders…");
  await expect(submit(page)).toBeDisabled();
  await expect(from(page)).toBeDisabled();
  await sql("update sync_runs set seen = 50, created = 48, skipped = 2 where id = $1", [run]);
  await expect(counts(page)).toHaveText([/New orders\s*48/, /Already here\s*0/, /Nothing.*2/]);
  // It goes on without this window.
  await form(page).getByRole("button", { name: "Close" }).first().click();
  await expect(opener(page)).toBeFocused();
  await sql(
    `update sync_runs set status = 'done', finished_at = now(), seen = 60, created = 55,
            already_there = 2, unreadable = 1 where id = $1`,
    [run],
  );
  await opener(page).click();
  await expect(form(page).getByRole("status")).toHaveText("The last import is done.");
  await expect(counts(page)).toHaveText([
    /New orders\s*55/,
    /Already here\s*2/,
    /Nothing.*2/,
    /Could not be read\s*1/,
  ]);
  await expect(submit(page)).toBeEnabled();
});

test("AC-18: after a failure the reason is said and its day is filled in", async ({ page }) => {
  await addRun(day(5), "failed", { seen: 3, created: 2, refused: 1 });
  await openImport(page);
  await expect(form(page).getByRole("status")).toContainText("the store is paused");
  await expect(counts(page).last()).toHaveText(/Refused\s*1/);
  await expect(from(page)).toHaveValue(day(5));
  await expect(form(page)).toContainText("Carries on where the last import stopped.");
  await from(page).fill(day(4));
  await expect(form(page)).toContainText("At most 59 days ago.");
  // The API's own refusal: somebody else started one in the meantime.
  const other = await addRun(day(4), "running");
  await submit(page).click();
  await expect(form(page).getByRole("alert")).toContainText("being read now");
  await sql("delete from sync_runs where id = $1", [other]);
});

test("AC-18: an import that got lost says so and can be started again", async ({ page }) => {
  await sql(
    `insert into sync_runs (org_id, client_id, store_id, kind, status, from_date, updated_at)
     select org_id, client_id, id, 'backfill', 'running', $2::date, now() - interval '3 hours'
       from stores where id = $1`,
    [made.store, day(6)],
  );
  await openImport(page);
  await expect(form(page).getByRole("status")).toContainText("no progress for 2 hours");
  await expect(from(page)).toHaveValue(day(6));
  await expect(form(page)).toContainText("Carries on where the last import stopped.");
  await expect(submit(page)).toBeEnabled();
  await sql("delete from sync_runs where store_id = $1 and status = 'running'", [made.store]);
});

test("a supervisor has no import, and the API refuses one", async ({ page }) => {
  await openClient(page, SUPERVISOR);
  await expect(
    drawer(page).getByRole("button", { name: `Products of ${STORE}`, exact: true }),
  ).toBeVisible();
  await expect(opener(page)).toHaveCount(0);
  const status = await page.evaluate(
    async (path) => (await fetch(path)).status,
    `/api/v1/clients/${made.client}/stores/${made.store}/sync-runs`,
  );
  expect(status).toBe(403);
});

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 390]) {
    test(`no serious axe issue in the import, ${theme} at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.addInitScript((t) => window.localStorage.setItem("theme", t), theme);
      await openImport(page);
      // With the day's own message, and nothing sent.
      await expect(counts(page)).toHaveCount(4);
      await from(page).fill("");
      await submit(page).click();
      await expect(form(page)).toContainText("Pick a day.");
      const fits = async (name: string) => {
        const wide = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(wide).toBeLessThanOrEqual(width);
        expect(await seriousAxe(page), name).toEqual([]);
        if (process.env.STORE_BACKFILL_SHOTS) {
          await page.screenshot({
            path: `${process.env.STORE_BACKFILL_SHOTS}/${name}-${theme}-${width}.png`,
          });
        }
      };
      await fits("import");
    });
  }
}
