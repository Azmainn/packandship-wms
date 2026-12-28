import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { Client } from "pg";
import { seriousAxe } from "./axe";
import { acceptInvite, signInAs } from "./session";
import { readState } from "./stack";
import { ADMIN, OPERATOR } from "./users";

// Spec 0023, PR 2: stopping an order and ending the stop on screen, one order and in bulk, as an
// operator, a supervisor and a client admin. It makes its own client through the API and leaves the
// seeded ones alone. Made up people only.
test.describe.configure({ mode: "serial" });

const CLIENT = { id: "", code: "HOLDELM", name: "Elm Holds" };
const SUPERVISOR = "elm.supervisor@example.com";
const CLIENT_ADMIN = "elm.admin@example.com";
const PASSWORD = "elm holds long passphrase 7";
/** No other test uses this word, so the API's log can be searched for it. */
const PRIVATE = /pumperdink/i;
const PETRA = {
  name: "Petra Pumperdink",
  address1: "9 Example Way",
  city: "Boise",
  region: "ID",
  postalCode: "83702",
};
interface Order {
  id: string;
  number: string;
}
const orders: Order[] = [];
let skuId = "";
const order = (i: number) => orders[i]!;

const drawer = (page: Page) => page.locator("[data-slot=detail-drawer]");
const footer = (page: Page) => drawer(page).locator("footer");
const footerButtons = (page: Page) => footer(page).getByRole("button");
const press = (page: Page, name: string) =>
  footer(page).getByRole("button", { name, exact: true }).click();
const dialog = (page: Page) => page.locator("[data-slot=dialog-content]");
const submit = (page: Page) => dialog(page).locator("button[type=submit]");
const words = (page: Page) => dialog(page).getByRole("textbox");
const row = (page: Page, { id }: Order) => page.locator(`[data-row-id="${id}"]`);
const pick = (page: Page, { number }: Order) =>
  page.getByRole("checkbox", { name: `Select order ${number}` }).click();
const bar = (page: Page) => page.getByRole("region", { name: "Selection" });
const reasons = (page: Page) =>
  dialog(page).getByRole("list", { name: "Reasons" }).getByRole("listitem");
const notes = (page: Page) =>
  drawer(page).getByRole("list", { name: "Order notes" }).getByRole("listitem");
const toastOf = (page: Page, text: string) =>
  page.locator("[data-sonner-toast]").filter({ hasText: text });
async function chooseReason(page: Page, name: string) {
  await dialog(page).getByRole("combobox", { name: "Reason" }).click();
  await page.getByRole("option", { name }).click();
}

async function sql(text: string, params: unknown[] = []) {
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
const act = (page: Page, { id }: Order, action: string, body: object) =>
  call(page, "POST", `/api/v1/orders/${id}/${action}`, body);
async function versionOf(page: Page, { id }: Order) {
  return Number((await call(page, "GET", `/api/v1/orders/${id}`)).orderVersion);
}
const makeOrder = async (page: Page) => {
  const body = { clientId: CLIENT.id, shipTo: PETRA, lines: [{ skuId, quantity: 1 }] };
  const made = (await call(page, "POST", "/api/v1/orders", body)).order as Order;
  return { id: made.id, number: made.number };
};

/** Opens a list as this person, the sidebar on this spec's client where there is a choice. */
async function open(page: Page, email: string, path: string) {
  await signInAs(page, email);
  const url = new URL(page.url()).origin;
  await page.context().addCookies([{ name: "pns_client", value: CLIENT.id, url }]);
  await page.goto(path);
  await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
  await expect(page.locator("table[aria-label=Orders]")).not.toHaveAttribute("aria-busy", "true");
}
async function openOrder(page: Page, email: string, { id, number }: Order) {
  await open(page, email, `/orders?tab=all&order=${id}`);
  await expect(drawer(page).getByRole("heading", { level: 2 })).toHaveText(number);
}
/** Someone else acts meanwhile, in a browser of their own. */
async function meanwhile(page: Page, email: string, run: (other: Page) => Promise<unknown>) {
  const context = await page.context().browser()!.newContext();
  const other = await context.newPage();
  await signInAs(other, email);
  await run(other);
  await context.close();
}

// The next spec file starts on a Ready to ship tab with no order in it.
test.afterAll(async ({ browser }) => {
  const page = await browser.newPage();
  await signInAs(page, ADMIN);
  for (const { id } of await sql(
    "select id from orders where client_id = $1 and status = 'READY_TO_SHIP'",
    [CLIENT.id || null],
  )) {
    const made = { id: id!, number: "" };
    const expectedVersion = await versionOf(page, made);
    await act(page, made, "cancel", { expectedVersion, reason: "End of the test" });
  }
  await page.close();
});

test("setup: a client with its admin, a supervisor and orders that are ready", async ({
  page,
  browser,
}) => {
  await signInAs(page, ADMIN);
  const { code, name } = CLIENT;
  CLIENT.id = String((await call(page, "POST", "/api/v1/clients", { code, name })).id);
  await call(page, "POST", `/api/v1/clients/${CLIENT.id}/activate`);
  await call(page, "PATCH", `/api/v1/clients/${CLIENT.id}`, { shippingOnly: true });
  const sku = { clientId: CLIENT.id, sku: "ELM-TEE", name: "Elm tee", weightOz: 5 };
  skuId = String((await call(page, "POST", "/api/v1/skus", sku)).id);
  for (let i = 0; i < 9; i++) orders.push(await makeOrder(page));
  const [warehouse] = await sql("select warehouse_id as id from clients where id = $1", [
    CLIENT.id,
  ]);
  await call(page, "POST", "/api/v1/invites", {
    name: "Elm Supervisor",
    email: SUPERVISOR,
    role: "supervisor",
    warehouseIds: [warehouse!.id],
  });
  await call(page, "POST", "/api/v1/invites", {
    name: "Elm Client",
    email: CLIENT_ADMIN,
    role: "client_admin",
    clientIds: [CLIENT.id],
  });
  for (const [email, needsTwoFactor] of [
    [SUPERVISOR, false],
    [CLIENT_ADMIN, true],
  ] as const) {
    const context = await browser.newContext();
    await acceptInvite(await context.newPage(), email, PASSWORD, { needsTwoFactor });
    await context.close();
  }
});

test("AC-2, AC-12: an operator holds an order, with a reason and a note the client may read", async ({
  page,
}) => {
  await openOrder(page, OPERATOR, order(0));
  await expect(footerButtons(page)).toHaveText(["Hold"]);
  await press(page, "Hold");
  await expect(dialog(page)).toHaveAccessibleName(`Hold order ${order(0).number}`);
  await submit(page).click();
  await expect(dialog(page).getByText("Choose a reason.")).toBeVisible();
  await expect(dialog(page).getByRole("combobox", { name: "Reason" })).toBeFocused();

  await dialog(page).getByRole("combobox", { name: "Reason" }).click();
  await expect(page.getByRole("option")).toHaveText([
    "Address problem",
    "Customer request",
    "Payment or fraud check",
    "Stock problem",
    "Client instruction",
    "Other",
  ]);
  await page.getByRole("option", { name: "Other" }).click();
  await submit(page).click();
  await expect(dialog(page).getByText("Say what the reason is.")).toBeVisible();
  await expect(words(page)).toBeFocused();

  await expect(dialog(page).getByRole("checkbox", { name: "Show to client" })).not.toBeChecked();
  await expect(dialog(page)).toContainText("Only our team will see this. The client won't.");
  await chooseReason(page, "Payment or fraud check");
  await words(page).fill("Pumperdink card was refused twice");
  await dialog(page).getByRole("checkbox", { name: "Show to client" }).click();
  await expect(dialog(page)).toContainText("The client will see this, and it can't be taken back.");
  await submit(page).click();
  await expect(toastOf(page, `Order ${order(0).number} is on hold.`)).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
  await expect(
    drawer(page).getByText("On hold: Payment or fraud check", { exact: true }),
  ).toBeVisible();
  await expect(notes(page).first()).toContainText("Hold reason: Payment or fraud check");
  await expect(notes(page).first()).toContainText("Client can see this");
  // An operator may not end a hold, so there is nothing left to press; the focus stays inside.
  await expect(footer(page)).toHaveCount(0);
  await expect(drawer(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(row(page, order(0))).toContainText("On hold");
});

test("AC-9: the queue says why, since when and by whom, and marks a hold older than 24 hours", async ({
  page,
}) => {
  await meanwhile(page, OPERATOR, (other) =>
    act(other, order(1), "hold", { reason: "stock_problem" }),
  );
  await sql("update orders set held_at = now() - interval '30 hours' where id = $1", [order(1).id]);
  await open(page, SUPERVISOR, "/orders?tab=hold");
  const [operator] = await sql("select name from users where email = $1", [OPERATOR]);
  const hold = (o: Order) => row(page, o).getByRole("cell").nth(2);
  await expect(hold(order(1))).toHaveText(`Stock problem1 day · ${operator!.name}Overdue`);
  await expect(hold(order(0))).toHaveText(
    new RegExp(`^Payment or fraud check(now|\\d+ min) · ${operator!.name}$`),
  );
  // The client reads the organization, never the person.
  await open(page, CLIENT_ADMIN, "/orders?tab=hold");
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(row(page, order(1)).getByRole("cell").nth(1)).toHaveText(
    "Stock problem1 day · Pack and ShipOverdue",
  );
  await expect(page.locator("table[aria-label=Orders]")).not.toContainText(operator!.name!);
});

test("AC-5, AC-12: a client admin asks for a cancellation in their own words, once", async ({
  page,
}) => {
  await openOrder(page, CLIENT_ADMIN, order(0));
  await expect(footerButtons(page)).toHaveText(["Request cancellation"]);
  await press(page, "Request cancellation");
  await expect(dialog(page).getByRole("checkbox")).toHaveCount(0);
  await submit(page).click();
  await expect(dialog(page).getByText("Say why the order should be cancelled.")).toBeVisible();
  await words(page).fill("Pumperdink ordered it twice");
  await submit(page).click();
  await expect(toastOf(page, "cancellation requested")).toBeVisible();
  await expect(
    drawer(page).getByText("On hold: Cancellation requested", { exact: true }),
  ).toBeVisible();
  await expect(footer(page)).toHaveCount(0);
  await expect(notes(page).first()).toContainText("Pumperdink ordered it twice");
});

test("AC-7: an open request shows two answers; a decline brings the earlier hold back", async ({
  page,
}) => {
  await openOrder(page, OPERATOR, order(0));
  await expect(
    drawer(page).getByText("On hold: Cancellation requested", { exact: true }),
  ).toBeVisible();
  await expect(footer(page)).toHaveCount(0);

  await openOrder(page, SUPERVISOR, order(0));
  await expect(footerButtons(page)).toHaveText(["Decline", "Confirm cancellation"]);
  await press(page, "Decline");
  await expect(dialog(page)).toContainText(
    "The hold from before the request comes back: Payment or fraud check.",
  );
  await submit(page).click();
  await expect(dialog(page).getByText("Say why the request is declined.")).toBeVisible();
  await words(page).fill("It was packed already");
  await submit(page).click();
  await expect(toastOf(page, "request declined. It is on hold: Payment or fraud")).toBeVisible();
  await expect(
    drawer(page).getByText("On hold: Payment or fraud check", { exact: true }),
  ).toBeVisible();
  await expect(footerButtons(page)).toHaveText(["Cancel order", "Release"]);

  await openOrder(page, CLIENT_ADMIN, order(0));
  await expect(notes(page).first()).toContainText("Cancellation declined: It was packed already");
});

test("AC-3: a release after a change asks again, and never passes over a new request", async ({
  page,
}) => {
  await openOrder(page, SUPERVISOR, order(0));
  await press(page, "Release");
  await expect(dialog(page)).toContainText("On hold: Payment or fraud check.");
  await meanwhile(page, ADMIN, async (other) => {
    const expectedVersion = await versionOf(other, order(0));
    await act(other, order(0), "release", { expectedVersion });
    await act(other, order(0), "hold", { reason: "address_problem" });
  });
  await words(page).fill("Checked by phone");
  await submit(page).click();
  await expect(dialog(page).getByRole("alert")).toHaveText(
    "This order changed since you opened it. Check it and try again.",
  );
  // The dialog shows the order as it is now, and keeps what was typed.
  await expect(dialog(page)).toContainText("On hold: Address problem.");
  await expect(words(page)).toHaveValue("Checked by phone");

  await meanwhile(page, CLIENT_ADMIN, (other) =>
    act(other, order(0), "cancellation-request", { message: "Please stop it" }),
  );
  await submit(page).click();
  await expect(
    toastOf(page, "The client asked to cancel this order. Confirm or decline the request first."),
  ).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
  await expect(footerButtons(page)).toHaveText(["Decline", "Confirm cancellation"]);
});

test("AC-3: a release sends the order where its checks say, with the note", async ({ page }) => {
  await openOrder(page, SUPERVISOR, order(1));
  await press(page, "Release");
  await expect(dialog(page).getByRole("checkbox", { name: "Show to client" })).toBeDisabled();
  await words(page).fill("The shelf was counted again");
  await submit(page).click();
  await expect(toastOf(page, "released. It is ready to ship.")).toBeVisible();
  await expect(notes(page).first()).toContainText("OK to dispatchThe shelf was counted again");
  await expect(footerButtons(page)).toHaveText(["Cancel order", "Hold"]);
});

test("AC-6: a confirm without a reason takes the client's words", async ({ page }) => {
  await openOrder(page, SUPERVISOR, order(0));
  await press(page, "Confirm cancellation");
  await expect(dialog(page)).toContainText("the client's own words are the reason");
  await submit(page).click();
  await expect(toastOf(page, `Order ${order(0).number} cancelled.`)).toBeVisible();
  await expect(drawer(page).locator("[data-slot=status-pill]")).toHaveText("Cancelled");
  await expect(notes(page).first()).toContainText("CancellationPlease stop it");
  await expect(footer(page)).toHaveCount(0);
});

test("AC-4, AC-11: a cancel needs a reason; after a lost answer only the same can be sent", async ({
  page,
}) => {
  await openOrder(page, SUPERVISOR, order(2));
  await press(page, "Cancel order");
  await expect(dialog(page)).not.toContainText("in the store"); // A manual order is in no store.
  await submit(page).click();
  await expect(dialog(page).getByText("Say why the order is cancelled.")).toBeVisible();
  await words(page).fill("Entered twice");
  const sent: { key: string | undefined; body: unknown }[] = [];
  // The server does it, and the answer is lost on the way back.
  await page.route("**/api/v1/orders/*/cancel", async (route) => {
    const request = route.request();
    sent.push({ key: request.headers()["idempotency-key"], body: request.postDataJSON() });
    const answer = await route.fetch();
    if (sent.length === 1) await route.abort("connectionreset");
    else await route.fulfill({ response: answer });
  });
  await submit(page).click();
  await expect(dialog(page).getByRole("alert")).toHaveText(/^It is not known whether/);
  await expect(submit(page)).toHaveText("Check again");
  await submit(page).click();
  await expect(toastOf(page, `Order ${order(2).number} cancelled.`)).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  const [{ n } = { n: "" }] = await sql(
    "select count(*)::text as n from order_events where order_id = $1 and command = 'cancel'",
    [order(2).id],
  );
  expect(n).toBe("1");
});

test("AC-10: a bulk hold says what it could not hold; a bulk release says when all went well", async ({
  page,
}) => {
  await open(page, SUPERVISOR, "/orders?tab=all");
  for (const i of [2, 3, 4]) await pick(page, order(i));
  await expect(bar(page)).toContainText("3 orders selected");
  await expect(bar(page).getByRole("button")).toHaveText(["Clear", "Hold"]);
  await bar(page).getByRole("button", { name: "Hold" }).click();
  await expect(dialog(page)).toHaveAccessibleName("Hold 3 orders");
  await chooseReason(page, "Client instruction");
  await submit(page).click();
  await expect(dialog(page)).toHaveAccessibleName("2 held, 1 could not be held");
  await expect(reasons(page)).toHaveText([`Its status does not allow it${order(2).number}`]);
  await expect(dialog(page).getByRole("button", { name: "Try the rest again" })).toHaveCount(0);
  await dialog(page).getByRole("button", { name: "Close" }).first().click();
  await expect(bar(page)).toHaveCount(0);

  await page.getByRole("link", { name: "On hold" }).click();
  await page.getByRole("checkbox", { name: "Select all orders on this page" }).click();
  await expect(bar(page).getByRole("button")).toHaveText(["Clear", "Release"]);
  await bar(page).getByRole("button", { name: "Release" }).click();
  await submit(page).click();
  await expect(toastOf(page, "2 released")).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByText(`No orders are on hold for ${CLIENT.name}`)).toBeVisible();
});

test("AC-10: a request may be picked and is not released; a changed order is said to be", async ({
  page,
}) => {
  await meanwhile(page, OPERATOR, async (other) => {
    for (const i of [3, 4, 5]) await act(other, order(i), "hold", { reason: "customer_request" });
  });
  await meanwhile(page, CLIENT_ADMIN, (other) =>
    act(other, order(3), "cancellation-request", { message: "Not needed" }),
  );
  await open(page, SUPERVISOR, "/orders?tab=hold");
  for (const i of [3, 4, 5]) await pick(page, order(i));
  await bar(page).getByRole("button", { name: "Release" }).click();
  await meanwhile(page, ADMIN, async (other) => {
    const expectedVersion = await versionOf(other, order(4));
    await act(other, order(4), "release", { expectedVersion });
    await act(other, order(4), "hold", { reason: "stock_problem" });
  });
  await submit(page).click();
  await expect(dialog(page)).toHaveAccessibleName("1 released, 2 could not be released");
  await expect(reasons(page)).toHaveText([
    `Cancellation requested: confirm or decline it in the order${order(3).number}`,
    `Changed since the list was loaded${order(4).number}`,
  ]);
  await expect(dialog(page).getByRole("button", { name: "Close" }).last()).toBeFocused();
});

test("AC-10: what was not tried is tried again with the same request and key", async ({ page }) => {
  await open(page, SUPERVISOR, "/orders");
  const picked = [order(6), order(7), order(8)];
  const sent: { key: string | undefined; body: unknown }[] = [];
  // The first answer is made up: three faults in a row can't be made on a sound stack.
  await page.route("**/api/v1/orders/bulk/hold", async (route) => {
    const request = route.request();
    sent.push({ key: request.headers()["idempotency-key"], body: request.postDataJSON() });
    if (sent.length > 1) return route.continue();
    const result = (i: number) => ["ok", "INTERNAL_ERROR", "NOT_TRIED"][i];
    return route.fulfill({
      json: { results: picked.map(({ id }, i) => ({ orderId: id, result: result(i) })) },
    });
  });
  for (const o of picked) await pick(page, o);
  await bar(page).getByRole("button", { name: "Hold" }).click();
  await chooseReason(page, "Address problem");
  await submit(page).click();
  await expect(dialog(page)).toHaveAccessibleName("1 held, 2 could not be held");
  await expect(reasons(page)).toHaveText([
    `Something went wrong on our side${order(7).number}`,
    `Not tried: we stopped after 3 errors in a row${order(8).number}`,
  ]);
  await expect(bar(page)).toContainText("2 orders selected"); // They can still be held.
  await dialog(page).getByRole("button", { name: "Try the rest again" }).click();
  await expect(toastOf(page, "3 held")).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
  await expect(bar(page)).toHaveCount(0);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  const held = await sql("select id from orders where id = any($1) and status = 'ON_HOLD'", [
    picked.map(({ id }) => id),
  ]);
  expect(held).toHaveLength(3);
});

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 390]) {
    test(`${theme} at ${width} px: no serious axe issue, nothing cut off`, async ({
      page,
    }, testInfo) => {
      test.setTimeout(120_000);
      const dir = process.env.E2E_SCREENSHOT_DIR ?? testInfo.outputPath();
      const check = async (name: string) => {
        await page.evaluate(() => {
          for (const a of document.getAnimations()) if (a instanceof CSSTransition) a.finish();
        });
        expect(await seriousAxe(page), name).toEqual([]);
        const fits = () =>
          document.documentElement.scrollWidth <= window.innerWidth &&
          [
            ...document.querySelectorAll("[data-slot=dialog-content], [data-slot=detail-drawer]"),
          ].every((el) => el.scrollWidth <= el.clientWidth);
        expect(await page.evaluate(fits), name).toBe(true);
        await page.screenshot({
          path: `${dir}/holds-${name}-${width}-${theme}.png`,
          animations: "disabled",
        });
      };
      /** The table needs no sideways scroll of its own. */
      const tableFits = async () => {
        const box = page.locator("table[aria-label=Orders]").locator("..");
        expect(await box.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
      };
      await page.setViewportSize({ width, height: 844 });
      await page.addInitScript((t) => window.localStorage.setItem("theme", t), theme);
      await sql("update orders set held_at = now() - interval '30 hours' where id = $1", [
        order(4).id,
      ]);
      await open(page, SUPERVISOR, "/orders?tab=hold");
      await expect(row(page, order(4))).toContainText("Overdue");
      await tableFits();
      await pick(page, order(3));
      await expect(bar(page)).toBeVisible();
      await check("queue");
      // Refused as a whole, so the picture can be taken again: an open request is never released.
      await bar(page).getByRole("button", { name: "Release" }).click();
      await check("bulk-release");
      await submit(page).click();
      await expect(dialog(page)).toHaveAccessibleName("0 released, 1 could not be released");
      await check("bulk-result");
      if (width === 390) {
        for (const target of await dialog(page).getByRole("button").all()) {
          expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        }
      }
      await page.keyboard.press("Escape");

      await openOrder(page, SUPERVISOR, order(3));
      await check("request");
      await press(page, "Decline");
      await submit(page).click();
      await check("decline");
      await page.keyboard.press("Escape");
      await expect(footer(page).getByRole("button", { name: "Decline" })).toBeFocused();
      await press(page, "Confirm cancellation");
      await check("confirm");

      await openOrder(page, SUPERVISOR, order(1));
      await press(page, "Hold");
      await submit(page).click();
      await words(page).fill("x ".repeat(1_005).trim());
      await check("hold");
      await openOrder(page, CLIENT_ADMIN, order(1));
      await press(page, "Request cancellation");
      await check("client-request");
    });
  }
}

test("the API's log holds no word that was typed", () => {
  expect(readFileSync(readState().apiLog, "utf8")).not.toMatch(PRIVATE);
});
