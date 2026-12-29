import { readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { Client } from "pg";
import { seriousAxe } from "./axe";
import { acceptInvite, account, reconnectRefused, signInAs } from "./session";
import { readState } from "./stack";
import { ADMIN, OPERATOR } from "./users";

// Spec 0018, slice 2: the order drawer (AC-19, AC-20), the notes thread between an operator and
// a client admin (AC-25), the note form and a save under trouble (AC-21), and the latest note on
// the row (AC-22). It makes its own client through the API and leaves the seeded ones alone.
// Made up people only.
test.describe.configure({ mode: "serial" });

const CEDAR = { id: "", code: "CEDAR", name: "Cedar Orders" };
const HAT = { id: "", code: "CED-HAT", name: "Cedar hat" };
const CLIENT_ADMIN = "cedar.admin@example.com";
const PASSWORD = "cedar orders long passphrase 9";
/** No other test uses these words, so a page and the API's log can be searched for them. */
const JOAN = {
  name: "Joan Marblewick",
  company: "Marblewick Works",
  address1: "7 Tallowmere Road",
  address2: "Dock 4",
  city: "Denver",
  region: "CO",
  postalCode: "80202",
  phone: "303-555-0117",
  email: "joan@marblewick.example",
};
const PRIVATE = /marblewick|tallowmere|snickerdoodle/i;
/** A complete order, one with gaps, and one more for the pictures. */
const orders = { full: { id: "", number: "" }, gaps: { id: "", number: "" } };

const table = (page: Page) => page.getByRole("table", { name: "Orders" });
const row = (page: Page, order: { id: string }) => page.locator(`[data-row-id="${order.id}"]`);
const drawer = (page: Page) => page.locator("[data-slot=detail-drawer]");
const section = (page: Page, name: string) => drawer(page).getByRole("region", { name });
const notes = (page: Page) =>
  drawer(page).getByRole("list", { name: "Order notes" }).getByRole("listitem");
const form = (page: Page) => drawer(page).getByRole("form", { name: "Add a note" });
const noteText = (page: Page) => form(page).getByRole("textbox", { name: "Note" });
/** What stands in place of the form until it is asked for. */
const opener = (page: Page) => section(page, "Notes").getByRole("button", { name: "Add note" });
async function openForm(page: Page) {
  await opener(page).click();
  await expect(noteText(page)).toBeFocused();
}
const addNote = (page: Page) => form(page).getByRole("button", { name: "Add note" });
const checkAgain = (page: Page) => form(page).getByRole("button", { name: "Check again" });
const showToClient = (page: Page) => form(page).getByRole("checkbox", { name: "Show to client" });
const toastOf = (page: Page, text: RegExp | string) =>
  page.locator("[data-sonner-toast]").filter({ hasText: text });
async function pickType(page: Page, name: string) {
  await form(page).getByRole("combobox", { name: "Type" }).click();
  await page.getByRole("option", { name }).click();
}

/** Runs one statement on the run's own database, for what no screen can do. */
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
async function makeOrder(page: Page, body: object) {
  const made = await call(page, "POST", "/api/v1/orders", { clientId: CEDAR.id, ...body });
  const { id, number } = made.order as { id: string; number: string };
  return { id, number };
}

async function openList(page: Page, email: string, path = "/orders?tab=all") {
  await signInAs(page, email);
  await page.goto(path);
  await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
  // By selector: behind an open drawer the table is hidden from screen readers.
  await expect(page.locator("table[aria-label=Orders]")).not.toHaveAttribute("aria-busy", "true");
}
/** The drawer of an order with everything in it loaded, opened by its link. */
async function openOrder(page: Page, email: string, order: { id: string }) {
  await openList(page, email, `/orders?tab=all&order=${order.id}`);
  await expect(section(page, "History").getByRole("listitem").first()).toBeVisible();
  await expect(section(page, "Notes").getByRole("status", { name: /Loading/ })).toHaveCount(0);
}

const endSession = (page: Page) => page.context().clearCookies();
const signInAgain = (page: Page, email: string) =>
  page.context().addCookies(account(email).cookies);

test("setup: a client with its admin, a complete order and one with gaps", async ({
  page,
  browser,
}) => {
  await signInAs(page, ADMIN);
  const { code, name } = CEDAR;
  CEDAR.id = String((await call(page, "POST", "/api/v1/clients", { code, name })).id);
  await call(page, "POST", `/api/v1/clients/${CEDAR.id}/activate`);
  await call(page, "PATCH", `/api/v1/clients/${CEDAR.id}`, { shippingOnly: true });
  await call(page, "POST", "/api/v1/skus", {
    clientId: CEDAR.id,
    sku: HAT.code,
    name: HAT.name,
    weightOz: 6,
  });
  const [sku] = await sql("select id from skus where client_id = $1", [CEDAR.id]);
  HAT.id = sku!.id!;
  orders.full = await makeOrder(page, {
    shipTo: JOAN,
    lines: [{ skuId: HAT.id, quantity: 2 }],
  });
  orders.gaps = await makeOrder(page, {
    shipTo: { name: "Joan Marblewick" },
    lines: [{ description: "Hand carved spoon", quantity: 1 }],
    allowIncomplete: true,
  });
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

test("AC-19: a row opens the drawer, and Esc, Back and the button close it", async ({ page }) => {
  await openList(page, OPERATOR, "/orders");
  const link = row(page, orders.full).getByRole("link");
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/orders\\?order=${orders.full.id}$`));
  await expect(drawer(page).getByRole("heading", { level: 2 })).toHaveText(orders.full.number);
  await page.keyboard.press("Escape");
  await expect(drawer(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/orders$/);
  await expect(link).toBeFocused();

  // A click elsewhere in the row does the same, on the other tab too.
  await page.getByRole("link", { name: "All orders" }).click();
  // A row clicked before the tab has changed wins, and Back then leads to the old tab.
  await expect(page).toHaveURL(/\/orders\?tab=all$/);
  await row(page, orders.full).getByRole("cell").nth(2).click();
  await expect(drawer(page).getByRole("heading", { level: 2 })).toHaveText(orders.full.number);
  await page.goBack();
  await expect(drawer(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/orders\?tab=all$/);

  // A link opens it, and closing leaves the list.
  await page.goto(`/orders?tab=all&order=${orders.gaps.id}`);
  await expect(drawer(page).getByRole("heading", { level: 2 })).toHaveText(orders.gaps.number);
  await drawer(page).getByRole("button", { name: "Close" }).click();
  await expect(page).toHaveURL(/\/orders\?tab=all$/);

  // Not an id, and an order that is not there, read the same.
  for (const value of ["nope", crypto.randomUUID()]) {
    await page.goto(`/orders?order=${value}`);
    await expect(drawer(page).getByText("Not available", { exact: true })).toBeVisible();
  }
});

test("AC-19, AC-25: the drawer holds the whole order, each name once, and no main button", async ({
  page,
}) => {
  await openOrder(page, OPERATOR, orders.full);
  const all = drawer(page);
  await expect(all.getByRole("heading", { level: 3 })).toHaveText([
    "Items",
    "Ship to",
    "Order details",
    "Notes",
    "History",
  ]);
  await expect(section(page, "Items").getByRole("listitem")).toHaveText([
    `${HAT.name}${HAT.code}× 2`,
  ]);
  await expect(section(page, "Ship to")).toHaveText(
    [
      "Ship to",
      JOAN.name,
      JOAN.company,
      JOAN.address1,
      JOAN.address2,
      "Denver, CO 80202",
      JOAN.phone,
      JOAN.email,
    ].join(""),
  );
  await expect(section(page, "Order details")).toContainText("Not tracked (shipping only)");
  await expect(section(page, "Order details")).toContainText("Manual entry");
  for (const name of [orders.full.number, CEDAR.name, "Manual and CSV", JOAN.name]) {
    await expect(all.getByText(name, { exact: true }), name).toHaveCount(1);
  }
  await expect(all.locator("[data-variant=primary]")).toHaveCount(0);
  await expect(section(page, "History").getByRole("listitem")).toHaveText([
    /^All checks passed\. Ready to ship\.Owner · /,
    /^Order received \(Manual entry\)\.Owner · /,
  ]);
  await expect(section(page, "Notes").getByText("No notes yet.")).toBeVisible();
});

test("AC-20: an order that is not complete says what is missing", async ({ page }) => {
  await openOrder(page, OPERATOR, orders.gaps);
  const all = drawer(page);
  await expect(all.locator("[data-slot=status-pill]")).toHaveText("New");
  await expect(
    all.getByText("Can't ship yet: Address incomplete, Product not matched", { exact: true }),
  ).toBeVisible();
  await expect(section(page, "Items")).toContainText("Hand carved spoon");
  await expect(section(page, "Items").getByText("Not in catalog", { exact: true })).toBeVisible();
  await expect(section(page, "Ship to")).toContainText("Joan Marblewick");
  await expect(section(page, "Ship to").getByRole("listitem")).toHaveText([
    "Street address is missing",
    "City is missing",
    "State is missing",
    "ZIP code is missing",
  ]);
});

test("AC-21, AC-22, AC-25: the operator adds an Internal note and one the client can see", async ({
  page,
}) => {
  await openOrder(page, OPERATOR, orders.full);
  const sent: { key: string | undefined; body: unknown }[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST")
      sent.push({ key: r.headers()["idempotency-key"], body: r.postDataJSON() as unknown });
  });
  await expect(form(page)).toHaveCount(0);
  await openForm(page);
  await expect(form(page).getByRole("combobox", { name: "Type" })).toHaveText("Internal");
  await form(page).getByRole("combobox", { name: "Type" }).click();
  await expect(page.getByRole("option")).toHaveText([
    "Internal",
    "Customer issue",
    "OK to dispatch",
  ]);
  await page.keyboard.press("Escape");
  await expect(form(page)).toBeVisible(); // Esc closed the list, not the drawer
  await expect(showToClient(page)).toBeDisabled();
  await expect(showToClient(page)).not.toBeChecked();
  await expect(form(page).getByRole("status")).toHaveText(
    "Only our team will see this. The client won't.",
  );

  // Nothing written: said under the field, and nothing is sent.
  await addNote(page).click();
  await expect(form(page).getByText("Write a note of up to 2,000 characters.")).toBeVisible();
  await expect(noteText(page)).toBeFocused();
  expect(sent).toEqual([]);

  await noteText(page).fill("Snickerdoodle box is on shelf 4\nsecond line");
  await addNote(page).click();
  await expect(toastOf(page, "Note added")).toBeVisible();
  // Saved: the form is gone again, and the focus is where it was opened.
  await expect(form(page)).toHaveCount(0);
  await expect(opener(page)).toBeFocused();
  await expect(notes(page)).toHaveCount(1);
  await expect(notes(page).first()).toContainText("InternalSnickerdoodle box is on shelf 4");

  await openForm(page);
  await pickType(page, "Customer issue");
  await expect(showToClient(page)).toBeEnabled();
  await expect(showToClient(page)).not.toBeChecked();
  await noteText(page).fill("Joan wants the blue snickerdoodle ribbon");
  await showToClient(page).click();
  await expect(form(page).getByRole("status")).toHaveText(
    "The client will see this, and it can't be taken back.",
  );
  await addNote(page).click();
  await expect(notes(page)).toHaveCount(2);
  await expect(notes(page).first()).toContainText("Customer issueClient can see this");
  await expect(notes(page).last()).not.toContainText("Client can see this");
  // The next note starts hidden again, and every note had a key of its own.
  await openForm(page);
  await expect(form(page).getByRole("combobox", { name: "Type" })).toHaveText("Internal");
  await expect(showToClient(page)).not.toBeChecked();
  expect(sent.map((s) => s.body)).toEqual([
    {
      type: "internal",
      body: "Snickerdoodle box is on shelf 4\nsecond line",
      visibleToClient: false,
    },
    {
      type: "customer_issue",
      body: "Joan wants the blue snickerdoodle ribbon",
      visibleToClient: true,
    },
  ]);
  expect(new Set(sent.map((s) => s.key)).size).toBe(2);

  // The row behind it has the newer one.
  await page.keyboard.press("Escape");
  // The first cell is the checkbox, for an operator may hold orders in bulk (spec 0023 AC-10).
  await expect(row(page, orders.full).getByRole("cell").nth(1)).toContainText(
    "Customer issue · Joan wants the blue snickerdoodle ribbon",
  );
});

test("AC-25: the client admin sees only the shared note, from the organization, and answers", async ({
  page,
}) => {
  await openOrder(page, CLIENT_ADMIN, orders.full);
  await expect(notes(page)).toHaveCount(1);
  await expect(notes(page).first()).toHaveText(
    /^Customer issueJoan wants the blue snickerdoodle ribbonPack and Ship · /,
  );
  const all = drawer(page);
  await expect(all).not.toContainText("shelf 4");
  await expect(all).not.toContainText("Client can see this");
  await expect(all).not.toContainText("Op E2E");
  await expect(section(page, "History").getByRole("listitem")).toHaveText([
    /^Ready to ship\.Pack and Ship · /,
    /^Order received\.Pack and Ship · /,
  ]);
  // The same names once, for this reader too.
  for (const name of [orders.full.number, CEDAR.name, "Manual and CSV", JOAN.name]) {
    await expect(all.getByText(name, { exact: true }), name).toHaveCount(1);
  }
  await openForm(page);
  await expect(showToClient(page)).toHaveCount(0);
  await expect(form(page).getByRole("status")).toHaveText(
    "The warehouse team and everyone on your account will see this.",
  );
  await expect(form(page).getByRole("combobox", { name: "Type" })).toHaveText("Customer issue");
  await pickType(page, "OK to dispatch");
  await noteText(page).fill("Snickerdoodle ribbon is fine, please ship");
  await addNote(page).click();
  await expect(notes(page).first()).toContainText("OK to dispatch");
  await expect(notes(page).first()).toContainText("Cedar Person · ");
  await page.keyboard.press("Escape");
  await expect(row(page, orders.full).getByRole("cell").first()).toContainText(
    "OK to dispatch · Snickerdoodle ribbon is fine",
  );
});

test("AC-25: the operator sees that note as the client's", async ({ page }) => {
  await openOrder(page, OPERATOR, orders.full);
  await expect(notes(page)).toHaveCount(3);
  await expect(notes(page).first()).toContainText("Cedar Person (client) · ");
  await expect(notes(page).first()).toContainText("Client can see this");
});

test.describe("a note under trouble (AC-21)", () => {
  const NOTES = "**/api/v1/orders/*/notes";
  /** Answers each POST with the next step; the last one stays. Returns what was sent. */
  async function answers(page: Page, ...steps: ((route: Route) => Promise<unknown>)[]) {
    const seen: { key: string | undefined; body: string | null }[] = [];
    await page.route(NOTES, async (route) => {
      const request = route.request();
      if (request.method() !== "POST") return route.fallback();
      seen.push({ key: request.headers()["idempotency-key"], body: request.postData() });
      await (steps.length > 1 ? steps.shift()! : steps[0]!)(route);
    });
    return seen;
  }
  const lost = async (route: Route) => {
    await route.fetch(); // saved on the server
    await route.abort("connectionreset");
  };

  test("a lost answer leaves only Check again: same key, same note, once", async ({ page }) => {
    await openOrder(page, OPERATOR, orders.gaps);
    const seen = await answers(page, lost, lost, (route) => route.continue());
    await openForm(page);
    await pickType(page, "Customer issue");
    await noteText(page).fill("Asked for a snickerdoodle spoon");
    await addNote(page).click();
    const alert = form(page).getByRole("alert");
    await expect(alert).toHaveText(
      "The note may not be saved. Check again asks once more and never adds it twice.",
    );
    await expect(checkAgain(page)).toBeFocused();
    await expect(addNote(page)).toHaveCount(0);
    // The fields are locked with what was sent.
    await noteText(page).evaluate((el) => (el as HTMLElement).focus());
    await expect(checkAgain(page)).toBeFocused();
    await page.waitForTimeout(500);
    expect(seen).toHaveLength(1); // nothing is sent again by itself
    await checkAgain(page).click();
    await expect(alert).toContainText("The note may not be saved.");
    await checkAgain(page).click();
    await expect(toastOf(page, "Note added")).toBeVisible();
    expect(seen).toHaveLength(3);
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[2]).toEqual(seen[0]);
    await expect(notes(page)).toHaveCount(1);
    // The next note has a key of its own.
    await openForm(page);
    await expect(noteText(page)).toHaveValue("");
    await noteText(page).fill("Another snickerdoodle");
    await addNote(page).click();
    await expect(notes(page)).toHaveCount(2);
    expect(seen[3]!.key).not.toBe(seen[0]!.key);
  });

  test("while it runs, nothing can be typed, closed or sent twice", async ({ page }) => {
    await openOrder(page, OPERATOR, orders.gaps);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const seen = await answers(page, async (route) => {
      await held;
      await route.continue();
    });
    await openForm(page);
    await noteText(page).fill("Slow snickerdoodle");
    await addNote(page).click();
    await expect(addNote(page)).toHaveAttribute("aria-busy", "true");
    await expect(form(page).locator("[inert]")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await expect(drawer(page)).toBeVisible();
    release();
    await expect(notes(page).first()).toContainText("Slow snickerdoodle");
    expect(seen).toHaveLength(1);
    await page.keyboard.press("Escape");
    await expect(drawer(page)).toHaveCount(0);
  });

  const open = async (page: Page, order: { id: string }) => {
    await row(page, order).getByRole("link").click();
    await expect(section(page, "Notes").getByRole("button").first()).toBeVisible();
  };
  const close = async (page: Page) => {
    await page.keyboard.press("Escape");
    await expect(drawer(page)).toHaveCount(0);
  };
  const MAY_NOT = "The note may not be saved. Open the order again and choose Check again.";
  const EXISTS = "This note was already saved. Check the notes below before adding it again.";

  test("an unclear note comes back with its order, open, and with its key", async ({ page }) => {
    await openList(page, OPERATOR);
    await open(page, orders.gaps);
    const seen = await answers(page, lost, (route) => route.continue());
    await openForm(page);
    await noteText(page).fill("Lost snickerdoodle");
    await addNote(page).click();
    await expect(checkAgain(page)).toBeVisible();
    await close(page);
    await expect(toastOf(page, MAY_NOT)).toBeVisible();
    // Another order has no form open; this one has it, as it was left.
    await open(page, orders.full);
    await expect(opener(page)).toBeVisible();
    await expect(form(page)).toHaveCount(0);
    await close(page);
    await open(page, orders.gaps);
    await expect(noteText(page)).toHaveValue("Lost snickerdoodle");
    await expect(form(page).getByRole("alert")).toContainText("The note may not be saved.");
    await checkAgain(page).click();
    await expect(toastOf(page, "Note added")).toBeVisible();
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual(seen[0]);
    await expect(notes(page).filter({ hasText: "Lost snickerdoodle" })).toHaveCount(1);
    await expect(form(page)).toHaveCount(0);
  });

  test("Back during a save: another order is free, and the form follows the answer", async ({
    page,
  }) => {
    await openList(page, OPERATOR);
    await open(page, orders.gaps);
    const release: (() => void)[] = [];
    await answers(page, async (route) => {
      await new Promise<void>((resolve) => release.push(resolve));
      await route.continue();
    });
    await openForm(page);
    await noteText(page).fill("Late snickerdoodle");
    await addNote(page).click();
    await expect.poll(() => release.length).toBe(1);
    await page.goBack();
    await expect(drawer(page)).toHaveCount(0);
    // The save of that order holds no other drawer.
    await open(page, orders.full);
    await close(page);
    // Opened again while it runs, it shows it running, and goes with the answer.
    await open(page, orders.gaps);
    await expect(addNote(page)).toHaveAttribute("aria-busy", "true");
    await page.keyboard.press("Escape");
    await expect(drawer(page)).toBeVisible();
    release[0]!();
    await expect(toastOf(page, "Note added")).toBeVisible();
    await expect(form(page)).toHaveCount(0);
    await expect(notes(page).first()).toContainText("Late snickerdoodle");
    await close(page);
    await expect(toastOf(page, MAY_NOT)).toHaveCount(0);
  });

  // Someone else on the same page is another-person.spec.ts: that page starts afresh.
  test("a key that is taken by a note this person can't read closes the form", async ({ page }) => {
    await openOrder(page, OPERATOR, orders.gaps);
    const seen = await answers(page, lost, (route) =>
      route.fulfill({
        status: 409,
        json: { code: "NOTE_REQUEST_KEY_CONFLICT", message: "This key is taken" },
      }),
    );
    await openForm(page);
    await pickType(page, "Customer issue");
    await noteText(page).fill("Colleague snickerdoodle");
    await showToClient(page).click();
    await addNote(page).click();
    await expect(checkAgain(page)).toBeVisible();
    await checkAgain(page).click();
    await expect(section(page, "Notes").getByRole("alert")).toHaveText(EXISTS);
    await expect(form(page)).toHaveCount(0);
    await expect(opener(page)).toBeFocused();
    await expect(notes(page).filter({ hasText: "Colleague snickerdoodle" })).toHaveCount(1);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual(seen[0]);
    await shots(page, "staff-note-exists", () =>
      drawer(page)
        .getByRole("heading", { level: 3, name: "Notes" })
        .evaluate((el) => el.scrollIntoView({ block: "start" })),
    );
    // A new form is empty: the words are not one press away.
    await openForm(page);
    await expect(noteText(page)).toHaveValue("");
    await expect(section(page, "Notes").getByRole("alert")).toHaveCount(0);
  });

  test("nor is a stored note that can't be read written again", async ({ page }) => {
    await openOrder(page, OPERATOR, orders.gaps);
    const seen = await answers(
      page,
      async (route) => {
        await route.fetch();
        await sql(
          `update order_notes set body_enc = left(body_enc, -8)
            where id = (select id from order_notes where order_id = $1
                         order by created_at desc limit 1)`,
          [orders.gaps.id],
        );
        await route.abort("connectionreset");
      },
      (route) => route.continue(),
    );
    await openForm(page);
    await noteText(page).fill("Broken snickerdoodle");
    await addNote(page).click();
    await checkAgain(page).click();
    await expect(section(page, "Notes").getByRole("alert")).toHaveText(EXISTS);
    await expect(form(page)).toHaveCount(0);
    await expect(notes(page).first()).toContainText("This note can't be shown right now.");
    expect(seen).toHaveLength(2);
  });

  test("a no to someone else says nothing about the first try", async ({ page }) => {
    await openOrder(page, OPERATOR, orders.gaps);
    const refuse = (status: number, code: string) => (route: Route) =>
      route.fulfill({ status, json: { code, message: "You can't add this type of note" } });
    const seen = await answers(
      page,
      lost,
      refuse(422, "NOTE_TYPE_NOT_ALLOWED"),
      refuse(404, "NOT_FOUND"),
      (route) => route.continue(),
    );
    await openForm(page);
    await noteText(page).fill("Patient snickerdoodle");
    await addNote(page).click();
    for (let i = 0; i < 3; i++) {
      // The lost first try may still be told; after a refusal no try can tell.
      await expect(form(page).getByRole("alert")).toHaveText(
        i === 0
          ? "The note may not be saved. Check again asks once more and never adds it twice."
          : "The note may not be saved. Check again can't tell right now. Reload the page and look at the notes before you add it again.",
      );
      await checkAgain(page).click();
      await expect.poll(() => seen.length).toBe(i + 2);
    }
    await expect(toastOf(page, "Note added")).toBeVisible();
    expect(new Set(seen.map((sent) => JSON.stringify(sent))).size).toBe(1);
    await expect(notes(page).filter({ hasText: "Patient snickerdoodle" })).toHaveCount(1);
  });

  test("a typed note is kept for its order when the drawer closes, until it is emptied", async ({
    page,
  }) => {
    await openList(page, OPERATOR);
    await open(page, orders.gaps);
    await openForm(page);
    await pickType(page, "Customer issue");
    await noteText(page).fill("Half a snickerdoodle");
    await showToClient(page).click();
    await close(page);
    await expect(page.locator("[data-sonner-toast]")).toHaveCount(0); // and nothing is asked
    await open(page, orders.full);
    await expect(form(page)).toHaveCount(0);
    await close(page);
    await open(page, orders.gaps);
    await expect(noteText(page)).toHaveValue("Half a snickerdoodle");
    await expect(form(page).getByRole("combobox", { name: "Type" })).toHaveText("Customer issue");
    await expect(showToClient(page)).toBeChecked();
    // In the page's memory only.
    expect(
      await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }])),
    ).not.toContain("snickerdoodle");
    await noteText(page).fill("");
    await expect(form(page)).toBeVisible();
    await close(page);
    await open(page, orders.gaps);
    await expect(opener(page)).toBeVisible();
    await expect(form(page)).toHaveCount(0);
  });

  test("a refusal that lands after Back keeps the words, and says so", async ({ page }) => {
    await openList(page, OPERATOR);
    await open(page, orders.gaps);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await answers(page, async (route) => {
      await held;
      await route.fulfill({
        status: 422,
        json: { code: "NOTE_TYPE_NOT_ALLOWED", message: "You can't add this type of note" },
      });
    });
    await openForm(page);
    await noteText(page).fill("Turned down snickerdoodle");
    await addNote(page).click();
    await page.goBack();
    await expect(drawer(page)).toHaveCount(0);
    release();
    await expect(
      toastOf(
        page,
        "Note not saved. You can't add this type of note. What you wrote is kept in the order.",
      ),
    ).toBeVisible();
    await open(page, orders.gaps);
    await expect(noteText(page)).toHaveValue("Turned down snickerdoodle");
    await expect(form(page).getByText("You can't add this type of note")).toBeVisible();
  });

  test("a next page that is no longer there says so, and does not load for ever", async ({
    page,
  }) => {
    await page.route("**/api/v1/orders/*/history?*", async (route) => {
      if (new URL(route.request().url()).searchParams.has("cursor")) {
        return route.fulfill({
          status: 404,
          json: { code: "NOT_FOUND", message: "Order not found" },
        });
      }
      const res = await route.fetch();
      const body = (await res.json()) as object;
      return route.fulfill({ response: res, json: { ...body, nextCursor: "next" } });
    });
    await openOrder(page, OPERATOR, orders.full);
    await drawer(page).getByRole("button", { name: "Show more history" }).click();
    await expect(section(page, "History").getByRole("alert")).toContainText("Order not found");
    await expect(section(page, "History").getByRole("status")).toHaveCount(0);
  });

  test("a refusal shows under its field, keeps the text and can be sent again", async ({
    page,
  }) => {
    await openOrder(page, OPERATOR, orders.gaps);
    const refuse = (body: object) => (route: Route) => route.fulfill({ status: 422, json: body });
    const seen = await answers(
      page,
      refuse({
        code: "VALIDATION_FAILED",
        message: "Some fields are missing or invalid",
        details: { issues: [{ path: "body", code: "too_big" }] },
      }),
      refuse({ code: "NOTE_TYPE_NOT_ALLOWED", message: "You can't add this type of note" }),
      (route) => route.continue(),
    );
    await openForm(page);
    await noteText(page).fill("Refused snickerdoodle");
    await addNote(page).click();
    await expect(form(page).getByText("Write a note of up to 2,000 characters.")).toBeVisible();
    await expect(noteText(page)).toBeFocused();
    await addNote(page).click();
    await expect(form(page).getByText("You can't add this type of note")).toBeVisible();
    await expect(form(page).getByRole("combobox", { name: "Type" })).toBeFocused();
    await expect(noteText(page)).toHaveValue("Refused snickerdoodle");
    await addNote(page).click();
    await expect(notes(page).first()).toContainText("Refused snickerdoodle");
    // One key from its first letter to its clear answer, like the order form.
    expect(new Set(seen.map((s) => s.key)).size).toBe(1);
  });

  test("a session that ended keeps what was typed; with nothing typed the page leaves", async ({
    page,
  }) => {
    await openOrder(page, OPERATOR, orders.gaps);
    const reads = [
      `/api/v1/orders/${orders.gaps.id}`,
      `/api/v1/orders/${orders.gaps.id}/notes`,
      "/api/v1/orders",
    ];
    await openForm(page);
    await noteText(page).fill("Kept snickerdoodle");
    await endSession(page);
    await reconnectRefused(page, reads);
    await expect(noteText(page)).toHaveValue("Kept snickerdoodle");
    await addNote(page).click();
    await expect(form(page).getByRole("alert")).toContainText("Your session has ended");
    await expect(noteText(page)).toHaveValue("Kept snickerdoodle");
    await expect(page).toHaveURL(new RegExp(orders.gaps.id));
    await signInAgain(page, OPERATOR);
    await addNote(page).click();
    await expect(notes(page).first()).toContainText("Kept snickerdoodle");

    await endSession(page);
    await page.evaluate(() => {
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event("online"));
    });
    await expect(page).toHaveURL(/\/sign-in/);
  });
});

test("AC-19: notes that can't be loaded leave the order on screen, with Retry", async ({
  page,
}) => {
  await page.route("**/api/v1/orders/*/notes?*", (route) =>
    route.fulfill({
      status: 500,
      json: { code: "INTERNAL_ERROR", message: "Something went wrong" },
    }),
  );
  await openList(page, OPERATOR, `/orders?tab=all&order=${orders.full.id}`);
  const failed = section(page, "Notes").getByRole("alert");
  await expect(failed).toContainText("The notes could not be loaded");
  await expect(section(page, "Ship to")).toContainText(JOAN.address1);
  await expect(section(page, "History").getByRole("listitem")).toHaveCount(2);
  await page.unroute("**/api/v1/orders/*/notes?*");
  await failed.getByRole("button", { name: "Retry" }).click();
  await expect(notes(page)).toHaveCount(3);
});

test("AC-19: more notes than a page holds: Show more reads the next ones", async ({ page }) => {
  await openList(page, OPERATOR);
  const many = await (async () => {
    await signInAs(page, ADMIN);
    return makeOrder(page, { shipTo: JOAN, lines: [{ skuId: HAT.id, quantity: 1 }] });
  })();
  for (let i = 1; i <= 21; i++) {
    await call(page, "POST", `/api/v1/orders/${many.id}/notes`, {
      type: "internal",
      body: `Snickerdoodle ${i}`,
    });
  }
  await page.goto(`/orders?tab=all&order=${many.id}`);
  await expect(notes(page)).toHaveCount(20);
  await expect(notes(page).first()).toContainText("Snickerdoodle 21");
  await drawer(page).getByRole("button", { name: "Show more notes" }).click();
  await expect(notes(page)).toHaveCount(21);
  await expect(notes(page).last()).toContainText("Snickerdoodle 1");
  await expect(drawer(page).getByRole("button", { name: "Show more notes" })).toHaveCount(0);
});

test("AC-10: an address and a note that can't be read say so, and the rest is there", async ({
  page,
}) => {
  const [kept] = await sql("select ship_to_city_enc as city from orders where id = $1", [
    orders.full.id,
  ]);
  await sql("update orders set ship_to_city_enc = left(ship_to_city_enc, -8) where id = $1", [
    orders.full.id,
  ]);
  const [note] = await sql(
    `select id, body_enc as body from order_notes where order_id = $1 order by created_at desc limit 1`,
    [orders.full.id],
  );
  await sql("update order_notes set body_enc = left(body_enc, -8) where id = $1", [note!.id!]);
  try {
    await openOrder(page, OPERATOR, orders.full);
    await expect(section(page, "Ship to")).toHaveText("Ship toAddress can't be read");
    await expect(section(page, "Items")).toContainText(HAT.name);
    await expect(notes(page).first()).toContainText("This note can't be shown right now.");
    await expect(notes(page).nth(1)).toContainText("blue snickerdoodle ribbon");
    await shots(page, "unreadable");
  } finally {
    await sql("update orders set ship_to_city_enc = $2 where id = $1", [
      orders.full.id,
      kept!.city!,
    ]);
    await sql("update order_notes set body_enc = $2 where id = $1", [note!.id!, note!.body!]);
  }
});

/** One state at both widths and themes, with axe and no sideways scroll. */
async function shots(page: Page, name: string, prepare?: () => Promise<unknown>) {
  const dir = process.env.E2E_SCREENSHOT_DIR ?? test.info().outputPath();
  for (const theme of ["light", "dark"]) {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate((t) => {
        document.documentElement.classList.toggle("dark", t === "dark");
        document.documentElement.style.colorScheme = t;
        // Colours fade from one theme to the other; axe must not measure them halfway.
        for (const a of document.getAnimations()) if (a instanceof CSSTransition) a.finish();
      }, theme);
      await prepare?.();
      expect(await seriousAxe(page), `${name} ${width} ${theme}`).toEqual([]);
      // Only the drawer's body scrolls: its title never leaves the screen.
      for (const el of await drawer(page).all()) {
        expect(await el.evaluate((d) => d.scrollHeight - d.clientHeight), name).toBe(0);
      }
      const wide = await drawer(page).evaluateAll((els) =>
        els.some((el) =>
          [el, ...el.querySelectorAll("*")].some(
            (part) =>
              part.scrollWidth > part.clientWidth + 1 &&
              getComputedStyle(part).overflowX === "auto",
          ),
        ),
      );
      expect(wide, `${name} ${width}: scrolls sideways`).toBe(false);
      await page.screenshot({
        path: `${dir}/drawer-${name}-${width}-${theme}.png`,
        animations: "disabled",
      });
    }
  }
}

test.describe("pictures of every state, with axe", () => {
  test.setTimeout(180_000);
  const top = (page: Page) => () =>
    drawer(page)
      .getByRole("heading", { level: 3, name: "Items" })
      .evaluate((el) => el.scrollIntoView({ block: "center" }));
  const at = (page: Page, name: string) => () =>
    drawer(page)
      .getByRole("heading", { level: 3, name })
      .evaluate((el) => el.scrollIntoView({ block: "start" }));

  test("staff", async ({ page }) => {
    await openList(page, OPERATOR);
    const fits = async () => {
      const box = page.locator("table[aria-label=Orders]").locator("..");
      expect(await box.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
      const note = row(page, orders.full).getByText(/^OK to dispatch/);
      expect((await note.boundingBox())!.height, "the note is one line").toBeLessThan(20);
    };
    await shots(page, "staff-row", fits);
    await openOrder(page, OPERATOR, orders.full);
    await shots(page, "staff-order", top(page));
    await shots(page, "staff-notes", at(page, "Notes"));
    await openForm(page);
    await shots(page, "staff-form", at(page, "Notes"));
    await shots(page, "staff-history", at(page, "History"));
    await pickType(page, "Customer issue");
    await noteText(page).fill("The customer asked for a gift box.");
    await showToClient(page).click();
    await shots(page, "staff-form-shown", at(page, "Notes"));
    await noteText(page).fill("");
    await addNote(page).click();
    await shots(page, "staff-form-error", at(page, "Notes"));
    await noteText(page).fill("x ".repeat(1_005).trim());
    await shots(page, "staff-form-long", at(page, "Notes"));
    await noteText(page).fill("The customer asked for a gift box.");
    await page.route("**/api/v1/orders/*/notes", (route) => route.abort("connectionreset"));
    await addNote(page).click();
    await expect(checkAgain(page)).toBeVisible();
    await shots(page, "staff-form-unclear", at(page, "Notes"));
  });

  test("an order with gaps, one on hold, and what is not there", async ({ page }) => {
    await openOrder(page, OPERATOR, orders.gaps);
    await shots(page, "staff-incomplete", top(page));
    // The system's own hold, which no screen makes: the owner login writes it with its event and note.
    await sql(
      `with o as (update orders set status = 'ON_HOLD', hold_reason = 'stock_problem',
                         held_at = now(), order_version = order_version + 1
                   where id = $1 returning *),
            e as (insert into order_events (org_id, client_id, order_id, order_version, command,
                                            from_status, to_status, reason_code, blockers)
                  select org_id, client_id, id, order_version, 'hold', 'NEW', status, hold_reason,
                         readiness_blockers from o returning *)
       insert into order_notes (id, org_id, client_id, order_id, type, visible_to_client,
                                author_kind, order_event_id)
       select gen_random_uuid(), org_id, client_id, order_id, 'hold_reason', true, 'system', id from e`,
      [orders.gaps.id],
    );
    await page.reload();
    await expect(drawer(page).getByText("On hold: Stock problem", { exact: true })).toBeVisible();
    await expect(notes(page).first()).toHaveText(/^Hold reason: Stock problemClient can see this/);
    await expect(section(page, "History").getByRole("listitem").first()).toHaveText(
      /^Put on hold: Stock problem\.Automatic · /,
    );
    await shots(page, "staff-on-hold", top(page));
    await page.goto(`/orders?tab=all&order=${crypto.randomUUID()}`);
    await expect(drawer(page).getByText("Not available", { exact: true })).toBeVisible();
    await shots(page, "not-available");
    await page.route("**/api/v1/orders/*/notes?*", (route) =>
      route.fulfill({
        status: 500,
        json: { code: "INTERNAL_ERROR", message: "Something went wrong" },
      }),
    );
    await page.goto(`/orders?tab=all&order=${orders.full.id}`);
    await expect(section(page, "Notes").getByRole("alert")).toBeVisible();
    await shots(page, "staff-notes-failed", at(page, "Notes"));
  });

  test("a client", async ({ page }) => {
    await openList(page, CLIENT_ADMIN);
    await shots(page, "client-row");
    await openOrder(page, CLIENT_ADMIN, orders.full);
    await shots(page, "client-order", top(page));
    await shots(page, "client-notes", at(page, "Notes"));
    await shots(page, "client-history", at(page, "History"));
    await openForm(page);
    await shots(page, "client-form", at(page, "Notes"));
    await openOrder(page, CLIENT_ADMIN, orders.gaps);
    await expect(drawer(page).getByText("On hold: Stock problem", { exact: true })).toBeVisible();
    await shots(page, "client-on-hold", top(page));
  });
});

test("on a phone the drawer has the full address that the list leaves out", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openList(page, OPERATOR);
  await expect(table(page).getByRole("columnheader", { name: "Ship to" })).toBeHidden();
  await row(page, orders.full).getByRole("link").click();
  const address = section(page, "Ship to");
  await address.scrollIntoViewIfNeeded();
  for (const text of [JOAN.name, JOAN.address1, "Denver, CO 80202", JOAN.phone]) {
    await expect(address.getByText(text, { exact: true })).toBeInViewport({ ratio: 1 });
  }
  expect(await drawer(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("AC-23: the API's log holds no word of a note or an address", () => {
  const log = readFileSync(readState().apiLog, "utf8");
  expect(log).toContain("order.note_added");
  expect(log).not.toMatch(PRIVATE);
});
