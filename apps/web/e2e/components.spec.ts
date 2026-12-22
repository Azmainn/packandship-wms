import { expect, test, type Locator, type Page } from "@playwright/test";
import { signInAs } from "./session";
import { OPERATOR } from "./users";

// Spec 0008 slice 2: the component set on /design-system, driven like a user would.
// The made up Orders screen has 23 orders (8 "Ready to ship", 2 "Shipped"), 8 a
// page, and a selection cap of 5. Made up data only.

const orders = (page: Page) => page.getByRole("table", { name: "Orders" });
const orderRow = (page: Page, n: number) =>
  orders(page)
    .getByRole("row")
    .filter({ hasText: `#${n}` });
/** The link in a row's first cell: what a keyboard or screen reader opens the order with. */
const orderLink = (page: Page, n: number) =>
  orders(page).getByRole("link", { name: `#${n}`, exact: true });
const rowBox = (page: Page, n: number) =>
  page.getByRole("checkbox", { name: `Select order #${n}` });

async function openShowcase(page: Page, query = "") {
  await page.goto(`/design-system${query}`);
  await expect(orderRow(page, 1023)).toBeVisible();
}

async function showTableAs(page: Page, mode: "Live" | "Loading" | "Empty" | "Error") {
  await page.getByLabel("Showcase only: show the table as").click();
  await page.getByRole("option", { name: mode, exact: true }).click();
}

test.beforeEach(async ({ page }) => {
  await signInAs(page, OPERATOR);
});

test.describe("DataTable (AC-7)", () => {
  test("shows loading, empty, and error with a Retry that loads the rows", async ({ page }) => {
    await openShowcase(page);
    await showTableAs(page, "Loading");
    await expect(orders(page)).toHaveAttribute("aria-busy", "true");
    await expect(orders(page).locator("[data-slot=skeleton]").first()).toBeVisible();

    await showTableAs(page, "Empty");
    await expect(orders(page).getByText("No orders match")).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Pages" })).toHaveCount(0);

    await showTableAs(page, "Error");
    const alert = orders(page).getByRole("alert");
    await expect(alert).toContainText("The orders could not be loaded. Try again.");
    await alert.getByRole("button", { name: "Retry" }).click();
    await expect(orderRow(page, 1023)).toBeVisible();
  });

  test("pages with Previous and Next only, and money is right aligned in tabular digits", async ({
    page,
  }) => {
    await openShowcase(page, "?view=all");
    const pager = page.getByRole("navigation", { name: "Pages" });
    await expect(pager.getByRole("button")).toHaveText(["Previous", "Next"]);
    await expect(pager.getByRole("button", { name: "Previous" })).toBeDisabled();
    // No page numbers and no totals anywhere near the table.
    await expect(pager).not.toContainText(/\d/);

    const total = orderRow(page, 1023).locator("[data-slot=money]");
    await expect(total).toHaveText("$12.99");
    const look = await total.evaluate((e) => {
      const s = getComputedStyle(e);
      const cell = getComputedStyle(e.closest("td")!);
      return { digits: s.fontVariantNumeric, align: cell.textAlign };
    });
    expect(look).toEqual({ digits: "tabular-nums", align: "right" });

    await pager.getByRole("button", { name: "Next" }).click();
    await expect(orderRow(page, 1015)).toBeVisible();
    await expect(orderRow(page, 1023)).toHaveCount(0);
    await pager.getByRole("button", { name: "Next" }).click();
    await expect(orderRow(page, 1007)).toBeVisible();
    await expect(pager.getByRole("button", { name: "Next" })).toBeDisabled();
    await pager.getByRole("button", { name: "Previous" }).click();
    await expect(orderRow(page, 1015)).toBeVisible();
  });

  test("Next keeps keyboard focus while the page loads and after", async ({ page }) => {
    await openShowcase(page, "?view=all");
    const next = page.getByRole("navigation", { name: "Pages" }).getByRole("button", {
      name: "Next",
    });
    await next.focus();
    await page.keyboard.press("Enter");
    await expect(next).toBeFocused();
    await expect(orderRow(page, 1015)).toBeVisible();
    await expect(next).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(orderRow(page, 1007)).toBeVisible();
    await expect(next).toBeFocused();
  });

  test("keeps picks by id across pages, caps them, and the bulk bar counts every page", async ({
    page,
  }) => {
    await openShowcase(page, "?view=all");
    const bar = page.getByRole("region", { name: "Selection" });
    await expect(bar).toHaveCount(0);

    await rowBox(page, 1023).check();
    await rowBox(page, 1022).check();
    await expect(bar).toContainText("2 orders selected");
    await expect(orderRow(page, 1023)).toHaveAttribute("data-selected", "true");

    await page.getByRole("button", { name: "Next" }).click();
    await expect(orderRow(page, 1015)).toBeVisible();
    // Header checkbox on page 2 picks from the top until the cap of 5: 3 more.
    const header = page.getByRole("checkbox", { name: "Select all orders on this page" });
    await expect(header).toHaveAttribute("aria-checked", "false");
    await header.click();
    await expect(bar).toContainText("5 orders selected");
    for (const n of [1015, 1014, 1013]) await expect(rowBox(page, n)).toBeChecked();
    await expect(rowBox(page, 1012)).not.toBeChecked();
    await expect(header).toHaveAttribute("aria-checked", "mixed");

    // At the cap: the other boxes are disabled and say why.
    const notice = page
      .getByRole("status")
      .filter({ hasText: "You can select up to 5 orders at a time." });
    await expect(notice).toBeVisible();
    await expect(rowBox(page, 1012)).toBeDisabled();
    await expect(rowBox(page, 1012)).toHaveAccessibleDescription(
      "You can select up to 5 orders at a time.",
    );

    // The picks on page 1 are still there after Previous.
    await page.getByRole("button", { name: "Previous" }).click();
    await expect(rowBox(page, 1023)).toBeChecked();
    await expect(rowBox(page, 1022)).toBeChecked();
    await expect(rowBox(page, 1021)).toBeDisabled();

    // Back on page 2: free one place, pick another row up to the cap again, then Clear
    // empties the whole selection.
    await page.getByRole("button", { name: "Next" }).click();
    await rowBox(page, 1015).uncheck();
    await expect(bar).toContainText("4 orders selected");
    await rowBox(page, 1012).check();
    await expect(bar).toContainText("5 orders selected");

    await bar.getByRole("button", { name: "Clear" }).click();
    await expect(bar).toHaveCount(0);
    await expect(rowBox(page, 1014)).not.toBeChecked();
  });

  test("the header checkbox clears a fully picked page and leaves other picks alone", async ({
    page,
  }) => {
    await openShowcase(page, "?view=all");
    await rowBox(page, 1023).check();
    // Filter down to the two shipped orders; the earlier pick is kept by id.
    await page.getByRole("group", { name: "Filters" }).getByLabel("Status").click();
    await page.getByRole("option", { name: "Shipped", exact: true }).click();
    await expect(orderRow(page, 1018)).toBeVisible();
    await rowBox(page, 1018).check();
    await rowBox(page, 1005).check();
    const header = page.getByRole("checkbox", { name: "Select all orders on this page" });
    await expect(header).toHaveAttribute("aria-checked", "true");
    await header.click();
    await expect(rowBox(page, 1018)).not.toBeChecked();
    await expect(rowBox(page, 1005)).not.toBeChecked();
    await expect(page.getByRole("region", { name: "Selection" })).toContainText("1 order selected");
  });

  test("the bulk bar never covers the focused row", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    await openShowcase(page, "?view=all");
    await rowBox(page, 1023).check();
    const bar = page.getByRole("region", { name: "Selection" });
    await expect(bar).toBeVisible();
    // It sits beside the sidebar, so the user menu at the sidebar's foot stays clear.
    const side = await page.locator("[data-slot=sidebar]").boundingBox();
    expect(Math.round((await bar.boundingBox())!.x)).toBe(Math.round(side!.x + side!.width));
    // Tab down through the rows; each focused element stays above the bar.
    await orderLink(page, 1023).focus();
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press("Tab");
      const focused = page.locator(":focus");
      const f = await focused.boundingBox();
      const b = await bar.boundingBox();
      expect(f, `tab ${i}: something has focus`).not.toBeNull();
      expect(b, "the bulk bar is on screen").not.toBeNull();
      expect(f!.y + f!.height, `tab ${i}`).toBeLessThanOrEqual(b!.y + 1);
    }
  });
});

test.describe("DetailDrawer (AC-8)", () => {
  test("opens from a row into the URL; Back, Esc and the close button close it; focus returns", async ({
    page,
  }) => {
    await openShowcase(page);
    const row = orderRow(page, 1023);
    const link = orderLink(page, 1023);
    // The link is the row's one way in for the keyboard, and a real address.
    await expect(link).toHaveAttribute("href", /[?&]order=o-1023$/);
    await expect(row).not.toHaveAttribute("tabindex");
    await link.focus();
    await page.keyboard.press("Enter");
    const drawer = page.getByRole("dialog", { name: "Order #1023" });
    await expect(drawer).toBeVisible();
    await expect(page).toHaveURL(/[?&]order=o-1023/);
    // Focus is inside while open: tabbing never leaves the drawer.
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("Tab");
      expect(await drawer.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    }

    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expect(page).not.toHaveURL(/order=/);
    await expect(link).toBeFocused();

    // A click anywhere in the row opens it too, and focus still returns to the link.
    await row.click();
    await expect(drawer).toBeVisible();
    await page.goBack();
    await expect(drawer).toHaveCount(0);
    await expect(page).not.toHaveURL(/order=/);
    await expect(link).toBeFocused();

    await row.click();
    await drawer.getByRole("button", { name: "Close" }).click();
    await expect(drawer).toHaveCount(0);
    await expect(page).not.toHaveURL(/order=/);
  });

  test("opening and closing again and again adds no history; one Back leaves the page", async ({
    page,
  }) => {
    await page.goto("/");
    await openShowcase(page);
    const link = orderLink(page, 1023);
    const drawer = page.getByRole("dialog", { name: "Order #1023" });
    const lengths: number[] = [];
    for (let i = 0; i < 3; i++) {
      await link.focus();
      await page.keyboard.press("Enter");
      await expect(drawer).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(drawer).toHaveCount(0);
      await expect(page).not.toHaveURL(/order=/);
      lengths.push(await page.evaluate(() => history.length));
    }
    expect(new Set(lengths).size).toBe(1);
    await page.goBack();
    await expect(page).not.toHaveURL(/design-system/);
  });

  test("Back then Forward brings the drawer back, and closing it still goes back", async ({
    page,
  }) => {
    await page.goto("/");
    await openShowcase(page);
    const row = orderRow(page, 1023);
    const drawer = page.getByRole("dialog", { name: "Order #1023" });
    await row.click();
    await expect(drawer).toBeVisible();
    const length = await page.evaluate(() => history.length);
    await page.goBack();
    await expect(drawer).toHaveCount(0);
    await page.goForward();
    await expect(drawer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expect(page).not.toHaveURL(/order=/);
    expect(await page.evaluate(() => history.length)).toBe(length);
    // One Back leaves the page: no second list entry was left behind.
    await page.goBack();
    await expect(page).not.toHaveURL(/design-system/);
  });

  test("is 480 px, 640 px when wide, and full width below 768 px", async ({ page }) => {
    const width = async (query: string, name: string) => {
      await page.goto(`/design-system${query}`);
      const drawer = page.getByRole("dialog", { name });
      await expect(drawer).toBeVisible();
      return Math.round((await drawer.boundingBox())!.width);
    };
    await page.setViewportSize({ width: 1280, height: 900 });
    expect(await width("?order=o-1023", "Order #1023")).toBe(480);
    expect(await width("?order=o-1020", "Order #1020")).toBe(640);
    await page.setViewportSize({ width: 700, height: 900 });
    expect(await width("?order=o-1023", "Order #1023")).toBe(700);
  });

  test("a link opens it, a failed load offers Retry, and a missing item says not available", async ({
    page,
  }) => {
    await page.goto("/design-system?order=o-1013");
    const drawer = page.getByRole("dialog");
    await expect(drawer.getByRole("alert")).toContainText(
      "The order could not be loaded. Try again.",
    );
    await drawer.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByRole("dialog", { name: "Order #1013" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page).not.toHaveURL(/order=/);

    await page.goto("/design-system?order=o-1009");
    await expect(page.getByRole("dialog")).toContainText("Not available");
  });
});

test.describe("FilterBar and TimeRange (AC-9)", () => {
  test("More filters counts its active filters and Clear all resets everything", async ({
    page,
  }) => {
    await openShowcase(page, "?view=all");
    const filters = page.getByRole("group", { name: "Filters" });
    await expect(filters.getByRole("button", { name: "Clear all" })).toHaveCount(0);
    const range = filters.getByRole("radiogroup", { name: "Time range" });
    await expect(range.getByRole("radio")).toHaveText([
      "Today",
      "Week",
      "Month",
      "Quarter",
      "Lifetime",
    ]);

    // A primary filter changes the rows, and starts at page one also from page two.
    await page.getByRole("button", { name: "Next" }).click();
    await expect(orderRow(page, 1015)).toBeVisible();
    await filters.getByLabel("Status").click();
    await page.getByRole("option", { name: "Shipped", exact: true }).click();
    await expect(orders(page).getByRole("row")).toHaveCount(3); // header + 2 shipped

    // The secondary filters sit one level down, behind More filters.
    await expect(filters.getByLabel("Carrier")).toHaveCount(0);
    await filters.getByRole("button", { name: "More filters" }).click();
    const more = page.getByRole("dialog");
    await more.getByLabel("Carrier").click();
    await page.getByRole("option", { name: "UPS" }).click();
    await more.getByLabel("Notes").click();
    await page.getByRole("option", { name: "Has notes" }).click();
    await page.keyboard.press("Escape");
    await expect(filters.getByRole("button", { name: /^More filters\W+2 active$/ })).toBeVisible();

    await filters.getByRole("button", { name: "Clear all" }).click();
    await expect(filters.getByRole("button", { name: "More filters", exact: true })).toBeVisible();
    await expect(filters.getByLabel("Status")).toHaveText("All statuses");
    await expect(orderRow(page, 1023)).toBeVisible();
    await expect(filters.getByRole("button", { name: "Clear all" })).toHaveCount(0);
    // Focus does not drop to the page when the button it was on goes away.
    await expect(range.getByRole("radio", { name: "Week" })).toBeFocused();
  });

  test("a changed time range alone offers Clear all", async ({ page }) => {
    await openShowcase(page, "?view=all");
    const filters = page.getByRole("group", { name: "Filters" });
    await filters.getByRole("radio", { name: "Month" }).click();
    await filters.getByRole("button", { name: "Clear all" }).click();
    await expect(filters.getByRole("radio", { name: "Week" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });
});

test.describe("ConfirmDialog (AC-10)", () => {
  test("says what happens, names the action, and puts first focus on Cancel", async ({ page }) => {
    await page.goto("/design-system");
    const section = page.getByRole("region", { name: "Confirm dialogs" });
    await section.getByRole("button", { name: "Void label" }).click();
    const dialog = page.getByRole("alertdialog", { name: "Void this label?" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAccessibleDescription(/returns to the wallet\.$/);
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await expect(dialog.getByRole("button", { name: "Void label" })).toHaveAttribute(
      "data-variant",
      "danger",
    );
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // A failure stays in the dialog, with the reason.
    await section.getByRole("button", { name: "Void, with an error" }).click();
    const failing = page.getByRole("alertdialog");
    await failing.getByRole("button", { name: "Void label" }).click();
    await expect(failing.getByRole("alert")).toHaveText(
      "This label is on a SCAN form and cannot be voided.",
    );
    // A retry sends the same idempotency key, so the server would run it once.
    await failing.getByRole("button", { name: "Void label" }).click();
    await expect(page.getByText("Sent 2 times with 1 idempotency keys")).toBeAttached();
    await expect(failing.getByRole("alert")).toBeVisible();
    await failing.getByRole("button", { name: "Cancel" }).click();
    await expect(failing).toHaveCount(0);

    // The next opening starts clean (Greptile, PR 91): the reset runs on any close.
    await section.getByRole("button", { name: "Void, with an error" }).click();
    await expect(failing).toBeVisible();
    await expect(failing.getByRole("alert")).toHaveCount(0);
    await failing.getByRole("button", { name: "Void label" }).click();
    await expect(page.getByText("Sent 3 times with 2 idempotency keys")).toBeAttached();
  });
});

test("the scan input is 48 px, keeps focus, trims, ignores empty input and announces", async ({
  page,
}) => {
  await page.goto("/design-system");
  const section = page.getByRole("region", { name: "Scan input" });
  await section.getByRole("button", { name: "Show scan field" }).click();
  const scan = page.getByLabel("Scan an item or order barcode");
  await expect(scan).toBeFocused();
  expect((await scan.boundingBox())?.height).toBe(48);
  await scan.fill("   ");
  await scan.press("Enter");
  await expect(scan).toHaveAccessibleDescription("");
  await scan.fill("  SKU-100 ");
  await scan.press("Enter");
  await expect(scan).toHaveValue("");
  await expect(scan).toHaveAccessibleDescription("Scanned SKU-100");
  // A click on empty space puts focus back.
  await section.getByText("A scan screen sets touch density").click();
  await expect(scan).toBeFocused();
});

test("a failed product photo falls back to the neutral tile", async ({ page }) => {
  await page.goto("/design-system");
  await expect(page.getByRole("img", { name: "Photo failed to load" })).toHaveAttribute(
    "data-slot",
    "product-photo",
  );
  await expect(page.locator("img[alt='Photo failed to load']")).toHaveCount(0);
});

/** Width and height of each control a user can reach on the page. */
async function targetSizes(scope: Locator) {
  return scope.evaluate((root) => {
    const sel =
      "a[href], button, input, select, textarea, [role=checkbox], [role=switch], [role=combobox], [role=radio], [role=tab], [tabindex='0']";
    return (
      [...root.querySelectorAll<HTMLElement>(sel)]
        // A tab panel takes focus for the keyboard but is not something to tap.
        .filter((e) => !e.closest("[aria-hidden=true]") && e.getAttribute("role") !== "tabpanel")
        .filter((e) => e.getClientRects().length > 0)
        .map((e) => {
          // A visually hidden native input is used through its label.
          let r = e.getBoundingClientRect();
          if (r.width <= 1 && r.height <= 1) {
            const label =
              e.closest("label") ?? (e.id ? document.querySelector(`label[for="${e.id}"]`) : null);
            if (label) r = label.getBoundingClientRect();
          }
          const name =
            e.getAttribute("aria-label") ?? e.textContent?.trim().slice(0, 30) ?? e.tagName;
          return { name, w: Math.round(r.width), h: Math.round(r.height) };
        })
    );
  });
}

test.describe("sizes (AC-11)", () => {
  test("no target on the showcase is under 24 px, and controls follow the density", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openShowcase(page);
    const small = (await targetSizes(page.locator("main"))).filter((t) => t.w < 24 || t.h < 24);
    expect(small).toEqual([]);

    const h = async (l: Locator) => (await l.boundingBox())?.height;
    expect(await h(page.getByRole("region", { name: "Choices" }).getByLabel("Carrier"))).toBe(36);
    expect(await h(page.getByLabel("Client", { exact: true }).first())).toBe(36);
    expect(await h(page.getByRole("radio", { name: "Week" }))).toBe(36);
    expect(await h(page.getByRole("button", { name: "Confirm scan" }))).toBe(44);
    // Table rows are at least 40 px (Greptile, PR 91).
    const rows = await orders(page)
      .locator("tbody tr")
      .evaluateAll((trs) => trs.map((tr) => tr.getBoundingClientRect().height));
    expect(rows.length).toBeGreaterThan(0);
    expect(Math.min(...rows)).toBeGreaterThanOrEqual(40);
  });

  test("controls are 44 px below 768 px", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/design-system");
    const h = async (l: Locator) => (await l.boundingBox())?.height;
    expect(await h(page.getByRole("region", { name: "Choices" }).getByLabel("Carrier"))).toBe(44);
    expect(await h(page.getByRole("button", { name: "Print", exact: true }))).toBe(44);
    await expect(orderRow(page, 1023)).toBeVisible();
    const rows = await orders(page)
      .locator("tbody tr")
      .evaluateAll((trs) => trs.map((tr) => tr.getBoundingClientRect().height));
    expect(Math.min(...rows)).toBeGreaterThanOrEqual(44);
    await page.getByRole("region", { name: "Choices" }).getByLabel("Carrier").click();
    const option = page.getByRole("option").first();
    await expect(option).toBeVisible();
    expect(await h(option)).toBeGreaterThanOrEqual(44);
  });
});

test.describe("options (review major 2)", () => {
  test("the keyboard-highlighted option shows the 2 px accent ring", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openShowcase(page);
    const ring = (l: Locator) =>
      l.evaluate((e) => {
        const s = getComputedStyle(e);
        return { style: s.outlineStyle, width: s.outlineWidth, color: s.outlineColor };
      });
    const expected = { style: "solid", width: "2px", color: "rgb(31, 94, 255)" };

    // Keep the pointer off the lists, so only the keyboard moves the highlight.
    await page.mouse.move(0, 0);
    const carrier = page.getByRole("region", { name: "Choices" }).getByLabel("Carrier");
    await carrier.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowDown");
    const highlighted = page.locator("[role=option][data-highlighted]");
    await expect(highlighted).toHaveCount(1);
    await expect.poll(() => ring(highlighted)).toEqual(expected);
    await page.keyboard.press("Escape");

    const client = page.getByLabel("Client", { exact: true }).first();
    await client.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowDown");
    const picked = page.locator("[cmdk-item][data-selected=true]");
    await expect(picked).toHaveCount(1);
    await expect.poll(() => ring(picked)).toEqual(expected);
  });
});
