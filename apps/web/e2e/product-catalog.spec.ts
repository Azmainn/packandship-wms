import { expect, test, type Page } from "@playwright/test";
import { seriousAxe } from "./axe";
import { account, reconnectRefused, signInAs } from "./session";
import { ADMIN, CLIENT_ADMIN, OPERATOR } from "./users";

// Spec 0014 AC-19, the product catalog in a real browser: the admin creates, finds, edits
// and mistypes products for clients A and B; the operator only reads; A's client admin sees
// only A's product. Made up products only.
test.describe.configure({ mode: "serial" });

const A = "Acme Tees";
const B = "Bolt Goods";
const SKU = "CAT-TEE-1";
const NAME = "Catalog black tee";
const ids = { a: "", b: "" };

const table = (page: Page) => page.getByRole("table", { name: "Products" });
const row = (page: Page, id: string) => table(page).locator(`[data-row-id="${id}"]`);
const form = (page: Page, title = "New product") => page.getByRole("dialog", { name: title });
const drawerId = (page: Page) => new URL(page.url()).searchParams.get("sku") ?? "";

async function openInventory(page: Page, query = "") {
  await page.goto(`/inventory${query}`);
  await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
}

async function chooseClient(page: Page, name: string) {
  await form(page).getByRole("combobox", { name: "Client" }).click();
  await page.getByRole("combobox", { name: "Search clients" }).fill(name);
  await page.getByRole("option", { name }).click();
}

/** Waits for the list to answer for exactly this search. */
async function search(page: Page, text: string) {
  await page.getByLabel("Search", { exact: true }).fill(text);
  await expect
    .poll(() => new URL(page.url()).searchParams.get("q") ?? "", { message: "?q=" })
    .toBe(text);
  await expect(table(page)).not.toHaveAttribute("aria-busy", "true");
}

test("the admin creates a product with two barcodes and finds it by one", async ({ page }) => {
  await signInAs(page, ADMIN);
  await openInventory(page);
  await page.getByRole("button", { name: "New product" }).click();
  const dialog = form(page);

  // An empty form names what is missing, and sends nothing.
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(dialog.getByText("Choose a client.")).toBeVisible();
  await expect(dialog.getByLabel("SKU")).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByLabel("Name")).toHaveAttribute("aria-invalid", "true");

  await chooseClient(page, A);
  await dialog.getByLabel("SKU").fill(SKU);
  await dialog.getByLabel("Name").fill(NAME);
  // A scanner types and presses Enter: the barcode is added and the form stays open.
  const barcode = dialog.getByRole("textbox", { name: "Barcodes" });
  await barcode.fill("4006381333931");
  await barcode.press("Enter");
  await expect(barcode).toHaveValue("");
  // Typed and not added with Enter: saved all the same.
  await barcode.fill("4006381333948");
  await dialog.getByLabel("Weight (lb)").fill("1");
  await dialog.getByLabel("Weight (oz)").fill("4.5");
  await dialog.getByLabel("Length (in)").fill("10");
  await dialog.getByLabel("Width (in)").fill("8.5");
  await dialog.getByLabel("Height (in)").fill("1");
  await dialog.getByLabel("Fragile").check();
  await dialog.getByLabel("Safety stock").fill("5");
  await dialog.getByRole("button", { name: "Create product" }).click();

  await expect(page.getByText("Product created")).toBeVisible();
  const drawer = page.getByRole("dialog", { name: NAME });
  await expect(drawer).toBeVisible();
  ids.a = drawerId(page);
  for (const text of [SKU, A, "1 lb 4.5 oz", "10 × 8.5 × 1 in", "Fragile", "4006381333931"]) {
    await expect(drawer.getByText(text, { exact: true })).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(table(page).locator("[data-row-id]").first()).toHaveAttribute("data-row-id", ids.a);

  await search(page, "nothing like this");
  await expect(page.getByText("No products match your search")).toBeVisible();
  await search(page, "4006381333948");
  await expect(table(page).locator("[data-row-id]")).toHaveCount(1);
  await expect(row(page, ids.a)).toContainText("+1");
  // The search is in the URL, so a reload keeps it; Clear all drops it.
  await page.reload();
  await expect(page.getByLabel("Search", { exact: true })).toHaveValue("4006381333948");
  await expect(row(page, ids.a)).toBeVisible();
  await page.getByRole("button", { name: "Clear all" }).click();
  await expect(page).toHaveURL(/\/inventory$/);
});

test("the admin edits the weight and takes a barcode off", async ({ page }) => {
  await signInAs(page, ADMIN);
  await openInventory(page, "?q=cat-tee");
  await row(page, ids.a).click();
  const drawer = page.getByRole("dialog", { name: NAME });
  await drawer.getByRole("button", { name: "Edit" }).click();
  const dialog = form(page, "Edit product");
  // The client is text here, and the stored values are filled in.
  await expect(dialog.getByRole("combobox")).toHaveCount(0);
  await expect(dialog.getByText(A, { exact: true })).toBeVisible();
  await expect(dialog.getByLabel("Weight (oz)")).toHaveValue("4.5");
  await dialog.getByLabel("Weight (lb)").fill("2");
  await dialog.getByLabel("Weight (oz)").fill("");
  await dialog.getByRole("button", { name: "Remove barcode 4006381333931" }).click();
  const sent = page.waitForRequest((r) => r.method() === "PATCH");
  await dialog.getByRole("button", { name: "Save product" }).click();
  expect((await sent).postDataJSON()).toEqual({ weightOz: 32, barcodes: ["4006381333948"] });

  await expect(page.getByText("Product saved")).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(drawer.getByText("2 lb", { exact: true })).toBeVisible();
  await expect(drawer.getByText("4006381333931")).toHaveCount(0);
  await expect(drawer.getByText("4006381333948")).toBeVisible();
  // Closing the drawer keeps the search, and the row shows the saved values.
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\?q=cat-tee$/);
  await expect(row(page, ids.a)).toContainText("2 lb");
  await expect(row(page, ids.a)).not.toContainText("+1");

  // Saving with nothing changed closes the form and sends nothing.
  await row(page, ids.a).click();
  await drawer.getByRole("button", { name: "Edit" }).click();
  let patches = 0;
  page.on("request", (r) => {
    if (r.method() === "PATCH") patches++;
  });
  await dialog.getByRole("button", { name: "Save product" }).click();
  await expect(dialog).toHaveCount(0);
  expect(patches).toBe(0);
});

test("a taken code or barcode shows under its field; client B may use both", async ({ page }) => {
  await signInAs(page, ADMIN);
  await openInventory(page);
  await page.getByRole("button", { name: "New product" }).click();
  const dialog = form(page);
  await chooseClient(page, A);
  await dialog.getByLabel("SKU").fill(SKU.toLowerCase());
  await dialog.getByLabel("Name").fill("Second tee");
  await dialog.getByRole("textbox", { name: "Barcodes" }).fill("4006381333948");
  const save = dialog.getByRole("button", { name: "Create product" });
  await save.click();
  await expect(dialog.getByText("This client already has a product with this SKU.")).toBeVisible();
  await expect(dialog.getByLabel("SKU")).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByLabel("SKU")).toBeFocused();

  await dialog.getByLabel("SKU").fill("CAT-TEE-2");
  await save.click();
  await expect(
    dialog.getByText("4006381333948 is already on another product of this client."),
  ).toBeVisible();

  await chooseClient(page, B);
  await dialog.getByLabel("SKU").fill(SKU);
  await save.click();
  await expect(page.getByRole("dialog", { name: "Second tee" })).toBeVisible();
  ids.b = drawerId(page);
  expect(ids.b).not.toBe(ids.a);
});

test("a save with no answer keeps the form and what was typed", async ({ page }) => {
  // The web gives up after 30 seconds; here after 2.
  await page.addInitScript(() => {
    const real = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = (ms) => real(ms === 30_000 ? 2_000 : ms);
  });
  await signInAs(page, ADMIN);
  await openInventory(page);
  let posts = 0;
  await page.route("**/api/v1/skus", () => void posts++); // and never an answer
  await page.getByRole("button", { name: "New product" }).click();
  const dialog = form(page);
  await chooseClient(page, A);
  await dialog.getByLabel("SKU").fill("CAT-LOST");
  await dialog.getByLabel("Name").fill("Lost");
  const request = page.waitForRequest((r) => r.method() === "POST");
  await dialog.getByRole("button", { name: "Create product" }).click();
  await request;
  // The save may still land, so neither Esc nor Cancel closes the form.
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  // Nor do the fields take what would not be part of this save.
  await dialog.getByLabel("Name").evaluate((el) => (el as HTMLElement).focus());
  await page.keyboard.type(" typed too late");
  await expect(dialog.getByRole("button", { name: "Create product" })).toBeFocused();
  await expect(dialog.getByLabel("Name")).toHaveValue("Lost");
  await expect(dialog.getByText(/this may or may not have gone through/)).toBeVisible();
  await expect(dialog.getByLabel("SKU")).toHaveValue("CAT-LOST");
  expect(posts).toBe(1);
});

test("the sidebar's client pick narrows the list and hides the Client column", async ({ page }) => {
  await signInAs(page, ADMIN);
  await openInventory(page, "?q=CAT-TEE");
  const headers = table(page).getByRole("columnheader");
  await expect(headers).toHaveText(["Product", "SKU", "Client", "Barcode", "Weight"]);
  await expect(row(page, ids.a)).toBeVisible();
  await expect(row(page, ids.b)).toBeVisible();
  await page.locator("[data-slot=sidebar] [data-slot=client-switcher]").click();
  await page.getByRole("menuitem", { name: B }).click();
  await expect(headers).toHaveText(["Product", "SKU", "Barcode", "Weight"]);
  await expect(row(page, ids.b)).toBeVisible();
  await expect(row(page, ids.a)).toHaveCount(0);
  // A new product starts on the picked client.
  await page.getByRole("button", { name: "New product" }).click();
  await expect(form(page).getByRole("combobox", { name: "Client" })).toContainText(B);
});

test("the operator sees both products and may change neither", async ({ page }) => {
  await signInAs(page, OPERATOR);
  await openInventory(page, "?q=CAT-TEE");
  await expect(row(page, ids.a)).toBeVisible();
  await expect(row(page, ids.b)).toBeVisible();
  await expect(page.getByRole("button", { name: "New product" })).toHaveCount(0);
  await row(page, ids.a).click();
  const drawer = page.getByRole("dialog", { name: NAME });
  await expect(drawer.getByText(SKU, { exact: true })).toBeVisible();
  await expect(drawer.getByRole("button", { name: "Edit" })).toHaveCount(0);
});

test("the client admin of A sees only A's product; B's link is not available", async ({ page }) => {
  await signInAs(page, CLIENT_ADMIN);
  await openInventory(page);
  await expect(row(page, ids.a)).toBeVisible();
  await expect(table(page).locator("[data-row-id]")).toHaveCount(1);
  await expect(table(page).getByRole("columnheader", { name: "Client" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New product" })).toHaveCount(0);
  // Another client's product reads exactly like one that does not exist, or a junk id.
  for (const id of [ids.b, crypto.randomUUID(), "junk"]) {
    await openInventory(page, `?sku=${id}`);
    const drawer = page.getByRole("dialog", { name: "Product" });
    await expect(drawer.getByText("Not available")).toBeVisible();
  }
});

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 390]) {
    test(`no serious axe issue: list, drawer and form, ${theme} at ${width} px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.addInitScript((t) => window.localStorage.setItem("theme", t), theme);
      await signInAs(page, ADMIN);
      await openInventory(page, "?q=CAT-TEE");
      await expect(row(page, ids.a)).toBeVisible();
      expect(await seriousAxe(page)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      await row(page, ids.a).click();
      const drawer = page.getByRole("dialog", { name: NAME });
      await expect(drawer.getByText(SKU, { exact: true })).toBeVisible();
      expect(await seriousAxe(page)).toEqual([]);
      await drawer.getByRole("button", { name: "Edit" }).click();
      const dialog = form(page, "Edit product");
      await dialog.getByLabel("Name").fill("");
      await dialog.getByRole("button", { name: "Save product" }).click();
      await expect(dialog.getByLabel("Name")).toBeFocused();
      expect(await seriousAxe(page)).toEqual([]);
      // The buttons stay in view however long the form is.
      await expect(dialog.getByRole("button", { name: "Save product" })).toBeInViewport();
    });
  }
}

test.describe("answers the browser is given in place of the API's", () => {
  const LIST = "**/api/v1/skus?*";
  test.beforeEach(({ page }) => signInAs(page, ADMIN));

  test("a list that fails says so, and Retry loads it", async ({ page }) => {
    await page.route(LIST, (route) =>
      route.fulfill({ status: 500, json: { code: "INTERNAL_ERROR", message: "Something broke" } }),
    );
    await openInventory(page);
    await expect(table(page).getByRole("alert")).toContainText("This could not be loaded");
    await page.unroute(LIST);
    await table(page).getByRole("button", { name: "Retry" }).click();
    await expect(row(page, ids.a)).toBeVisible();
  });

  test("an empty list points to the one New product button", async ({ page }) => {
    await page.route(LIST, (route) => route.fulfill({ json: { items: [], nextCursor: null } }));
    await openInventory(page);
    await expect(table(page).getByText("No products yet")).toBeVisible();
    await expect(table(page).getByText(/Add the first one with New product/)).toBeVisible();
    await expect(page.getByRole("button", { name: "New product" })).toHaveCount(1);
  });

  test("a photo shows when it loads, and the neutral tile when it fails", async ({ page }) => {
    await page.route(LIST, async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { items: { id: string; imageUrl: string | null }[] };
      for (const item of body.items) {
        item.imageUrl =
          item.id === ids.a ? "/design-system/sample-product.webp" : "/no-such-photo.png";
      }
      await route.fulfill({ response: res, json: body });
    });
    await openInventory(page, "?q=CAT-TEE");
    await expect(row(page, ids.a).locator("img[data-slot=product-photo]")).toBeVisible();
    await expect(row(page, ids.b).locator("span[data-slot=product-photo]")).toBeVisible();
    await expect(row(page, ids.b).locator("img")).toHaveCount(0);
  });

  test("with the client list down, a sidebar pick is said to be left out", async ({ page }) => {
    await page.route("**/api/v1/me/context", (route) =>
      route.fulfill({ status: 500, json: { code: "INTERNAL_ERROR", message: "Something broke" } }),
    );
    await page.evaluate(() => (document.cookie = "pns_client=picked-before; path=/"));
    await openInventory(page, "?q=CAT-TEE");
    const note = page.getByRole("status").filter({ hasText: "Your clients could not be loaded" });
    await expect(note).toBeVisible();
    await expect(row(page, ids.b)).toBeVisible();
    await page.unroute("**/api/v1/me/context");
    await note.getByRole("button", { name: "Retry" }).click();
    await expect(note).toHaveCount(0);
  });
});

test("on a phone the code sits under the name; on a desktop only in its column", async ({
  page,
}) => {
  await signInAs(page, OPERATOR);
  await openInventory(page, "?q=CAT-TEE");
  const underName = row(page, ids.a).locator("td").first().getByText(SKU, { exact: true });
  await expect(underName).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(underName).toBeInViewport();
  // Both are really on screen: neither the name nor the code is squeezed or cut.
  for (const text of [underName, row(page, ids.a).getByText(NAME, { exact: true })]) {
    expect(
      await text.evaluate((el) => el.clientWidth >= 40 && el.scrollWidth <= el.clientWidth),
    ).toBe(true);
  }
  expect((await row(page, ids.a).boundingBox())!.height).toBeGreaterThanOrEqual(44);
});

test("a long name is cut in the list and shown whole, once, in the drawer", async ({ page }) => {
  await signInAs(page, ADMIN);
  const long = `${"Long sleeve organic cotton tee ".repeat(6)}end`;
  await page.route(`**/api/v1/skus/${ids.a}`, async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...((await res.json()) as object), name: long } });
  });
  await openInventory(page, `?sku=${ids.a}`);
  const title = page.getByRole("dialog").getByRole("heading", { name: long });
  await expect(title).toBeVisible();
  await expect(page.getByRole("dialog").getByText(long)).toHaveCount(1);
  expect(await title.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test.describe("a drawer opened again shows what it had while it loads", () => {
  /** Opens A's product, closes it, and opens it again with the new answer held back. */
  async function reopenWithSlowAnswer(page: Page, meanwhile: () => Promise<void>) {
    const url = `**/api/v1/skus/${ids.a}`;
    const drawer = page.getByRole("dialog").first();
    await openInventory(page, "?q=CAT-TEE");
    await row(page, ids.a).click();
    await expect(drawer.getByText(SKU, { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await meanwhile();
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let answered = () => {};
    const fetched = new Promise<void>((resolve) => (answered = resolve));
    await page.route(url, async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const res = await route.fetch(); // the server's answer at this moment, given later
      answered();
      await held;
      await route.fulfill({ response: res });
    });
    await row(page, ids.a).click();
    await page.getByRole("button", { name: "Edit" }).click();
    await fetched;
    const arrived = page.waitForResponse(
      (r) => r.url().endsWith(`/skus/${ids.a}`) && r.request().method() === "GET",
    );
    return async () => {
      release();
      await (await arrived).finished();
    };
  }

  test("an edit never undoes what a colleague changed in the meantime", async ({ page }) => {
    await signInAs(page, ADMIN);
    // A colleague saves another weight and one more barcode while the drawer is closed.
    const finish = await reopenWithSlowAnswer(page, async () => {
      const status = await page.evaluate(async (id) => {
        const res = await fetch(`/api/v1/skus/${id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ weightOz: 48, barcodes: ["4006381333948", "colleague-1"] }),
        });
        return res.status;
      }, ids.a);
      expect(status).toBe(200);
    });
    const dialog = form(page, "Edit product");
    await expect(dialog.getByLabel("Weight (lb)")).toHaveValue("2"); // still the old one
    await finish();
    // The drawer behind the form has the new values now; the form keeps what it opened with.
    await expect(page.locator("[data-slot=detail-drawer]")).toContainText("colleague-1");
    await dialog.getByLabel("Name").fill("Renamed tee");
    const sent = page.waitForRequest((r) => r.method() === "PATCH");
    await dialog.getByRole("button", { name: "Save product" }).click();
    expect((await sent).postDataJSON()).toEqual({ name: "Renamed tee" });
    const drawer = page.getByRole("dialog", { name: "Renamed tee" });
    await expect(drawer.getByText("3 lb", { exact: true })).toBeVisible();
    await expect(drawer.getByText("colleague-1")).toBeVisible();
  });

  test("an old answer that arrives after a save does not bring the old values back", async ({
    page,
  }) => {
    await signInAs(page, ADMIN);
    const finish = await reopenWithSlowAnswer(page, () => Promise.resolve());
    const dialog = form(page, "Edit product");
    await dialog.getByLabel("Name").fill(NAME);
    await dialog.getByRole("button", { name: "Save product" }).click();
    await expect(page.getByText("Product saved")).toBeVisible();
    await finish();
    // Give a wrong redraw the time to happen, then look.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 200))));
    await expect(page.getByRole("dialog", { name: NAME })).toBeVisible();
  });
});

test.describe("a save that ends after the person moved on, or ends unclear", () => {
  /** Holds the answers to `method` calls on `url`, with the server's work already done. */
  async function hold(page: Page, url: string, method: string, stub?: { code: string }) {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let reached = () => {};
    const arrived = new Promise<void>((resolve) => (reached = resolve));
    await page.route(url, async (route) => {
      if (route.request().method() !== method) return route.fallback();
      const res = stub ? null : await route.fetch();
      reached();
      await held;
      if (res) await route.fulfill({ response: res });
      else await route.fulfill({ status: 409, json: { ...stub, message: "Refused for a test." } });
    });
    return { release: () => release(), arrived };
  }
  const drawerOf = (page: Page) => page.locator("[data-slot=detail-drawer]");
  async function openEdit(page: Page) {
    await signInAs(page, ADMIN);
    await openInventory(page, "?q=CAT-TEE");
    await row(page, ids.a).click();
    await page.getByRole("button", { name: "Edit" }).click();
    return form(page, "Edit product");
  }

  test("it leaves another product that is still loading alone", async ({ page }) => {
    const dialog = await openEdit(page);
    await dialog.getByLabel("Safety stock").fill("6");
    const save = await hold(page, `**/api/v1/skus/${ids.a}`, "PATCH");
    const read = await hold(page, `**/api/v1/skus/${ids.b}`, "GET");
    await dialog.getByRole("button", { name: "Save product" }).click();
    await save.arrived;
    await page.goBack();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await row(page, ids.b).click();
    await read.arrived;
    save.release();
    await expect(page.getByText("Product saved")).toBeVisible();
    read.release();
    await expect(drawerOf(page).getByText(B, { exact: true })).toBeVisible();
  });

  test("a refusal nobody is there to see becomes a toast", async ({ page }) => {
    const dialog = await openEdit(page);
    await dialog.getByLabel("Name").fill("Never saved");
    const save = await hold(page, `**/api/v1/skus/${ids.a}`, "PATCH", { code: "SKU_ARCHIVED" });
    await dialog.getByRole("button", { name: "Save product" }).click();
    await save.arrived;
    await page.goBack();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    save.release();
    await expect(page.getByText("Product not saved. Refused for a test.")).toBeVisible();
  });

  test("a create that ends on another page says so and stays there", async ({ page }) => {
    await signInAs(page, ADMIN);
    await expect(page.locator("[data-shell-ready]")).toHaveCount(1);
    await page.getByRole("link", { name: "Inventory" }).click();
    await page.getByRole("button", { name: "New product" }).click();
    const dialog = form(page);
    await chooseClient(page, A);
    await dialog.getByLabel("SKU").fill("CAT-SLOW");
    await dialog.getByLabel("Name").fill("Slow to answer");
    const save = await hold(page, "**/api/v1/skus", "POST");
    await dialog.getByRole("button", { name: "Create product" }).click();
    await save.arrived;
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
    save.release();
    await expect(page.getByText("Product created")).toBeVisible();
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe("/");
  });

  test("after a lost answer, putting the old value back is sent too", async ({ page }) => {
    const dialog = await openEdit(page);
    const bodies: unknown[] = [];
    let lose = true;
    await page.route(`**/api/v1/skus/${ids.a}`, async (route) => {
      if (route.request().method() !== "PATCH") return route.fallback();
      bodies.push(route.request().postDataJSON());
      const res = await route.fetch(); // saved on the server
      if (lose) await route.abort("connectionreset");
      else await route.fulfill({ response: res });
    });
    await dialog.getByLabel("Name").fill("Saved but lost");
    await dialog.getByRole("button", { name: "Save product" }).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    // The drawer behind the form asks again and shows what the server holds.
    await expect(drawerOf(page)).toContainText("Saved but lost");
    expect(bodies).toEqual([{ name: "Saved but lost" }]); // never repeated by itself
    lose = false;
    await dialog.getByLabel("Name").fill(NAME);
    await dialog.getByRole("button", { name: "Save product" }).click();
    await expect(page.getByText("Product saved")).toBeVisible();
    expect(bodies).toEqual([{ name: "Saved but lost" }, { name: NAME }]);
    await expect(page.getByRole("dialog", { name: NAME })).toBeVisible();
  });
});

test.describe("a session that ends while the product form is open", () => {
  /** The open form with a name typed, and the list behind it refused after a sign out elsewhere. */
  async function typedThenSignedOut(page: Page) {
    await signInAs(page, ADMIN);
    await openInventory(page);
    await page.locator("[data-slot=sidebar] [data-slot=client-switcher]").click();
    await page.getByRole("menuitem", { name: A }).click();
    await page.getByRole("button", { name: "New product" }).click();
    await form(page).getByLabel("Name").fill("Typed with care");
    // As a sign out in another tab: the session and the client pick are gone, so the list
    // behind the form asks again when the person comes back.
    await page.context().clearCookies();
    const refused = page.waitForResponse((r) => r.url().includes("/api/v1/skus?"));
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    expect((await refused).status()).toBe(401);
    // Give a wrong redirect the time to happen, then look.
    await page.waitForTimeout(1_000);
    await expect(page).toHaveURL(/\/inventory$/);
    await expect(form(page).getByLabel("Name")).toHaveValue("Typed with care");
  }

  test("coming back keeps the form; signed in again, the list is read when it closes", async ({
    page,
  }) => {
    await typedThenSignedOut(page);
    await page.context().addCookies(account(ADMIN).cookies);
    await page.keyboard.press("Escape");
    await expect(form(page)).toHaveCount(0);
    await expect(table(page).locator("[data-row-id]").first()).toBeVisible();
    await expect(page).toHaveURL(/\/inventory$/);
  });

  for (const what of ["New product", "Edit product"]) {
    test(`a reconnect keeps the ${what} form and what was typed`, async ({ page }) => {
      await signInAs(page, ADMIN);
      await openInventory(page);
      const reads = ["/api/v1/me/context", "/api/v1/skus"];
      if (what === "New product") {
        await page.getByRole("button", { name: what }).click();
      } else {
        await table(page).locator("[data-row-id]").first().click();
        reads.push(`/api/v1/skus/${drawerId(page)}`);
        await page.getByRole("button", { name: "Edit" }).click();
      }
      await form(page, what).getByLabel("Name").fill("Typed with care");
      await page.context().clearCookies();
      await reconnectRefused(page, reads);
      await page.waitForTimeout(1_000);
      await expect(page).toHaveURL(/\/inventory/);
      await expect(form(page, what).getByLabel("Name")).toHaveValue("Typed with care");
    });
  }

  test("still signed out, closing the form goes to sign in", async ({ page }) => {
    await typedThenSignedOut(page);
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/sign-in$/);
  });
});
