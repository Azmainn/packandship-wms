import { createHmac, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { signInAs } from "./session";
import { readState } from "./stack";
import { ADMIN } from "./users";

// Spec 0026 AC-1, AC-2, AC-17: a store's message on its real way, through the web app to the API.
// Shopify signs the bytes it sends, so the web app may not change one. The store is not connected,
// so the job skips the message and no real shop is asked. Made up client, shop and keys only.
const SHOP = "made-up-juniper.myshopify.com";
const SECRET = "made-up-client-secret-2";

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
async function call(page: Page, method: string, path: string, body: object) {
  const res = await page.evaluate(
    async ([m, p, b]) => {
      const headers = {
        "content-type": "application/json",
        "idempotency-key": crypto.randomUUID(),
      };
      const r = await fetch(p, { method: m, headers, body: b });
      return { status: r.status, body: (await r.json()) as Record<string, unknown> };
    },
    [method, path, JSON.stringify(body)] as const,
  );
  expect(res.status, `${path}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
  return res.body;
}

test("a signed message passes the web app unchanged, and a changed one is refused", async ({
  page,
  baseURL,
}) => {
  await signInAs(page, ADMIN);
  const made = await call(page, "POST", "/api/v1/clients", { name: "Juniper Co", code: "JUNIPER" });
  const clientPath = `/api/v1/clients/${String(made.id)}`;
  await call(page, "POST", `${clientPath}/activate`, {});
  const client = await call(page, "POST", `${clientPath}/stores`, {
    channel: "shopify",
    name: "Juniper shop",
    shopDomain: SHOP,
  });
  const store = (client.stores as { id: string; shopDomain: string | null }[]).find(
    ({ shopDomain }) => shopDomain === SHOP,
  )!;
  await call(page, "PUT", `${clientPath}/stores/${store.id}/connection`, {
    appClientId: "made-up-client-id-2",
    appClientSecret: SECRET,
  });

  // Letters of more than one byte, odd spaces, and more than one chunk of them.
  const note = "Zoë \u2014 дверь 🚪 ".repeat(8_000);
  const body = Buffer.from(`{ "id":820982911946154508,\r\n\t"note" : "${note}" }\n`, "utf8");
  const webhookId = randomUUID();
  /** As Shopify's server sends it: no cookie, no origin. */
  const send = async (bytes: Buffer) => {
    const res = await fetch(`${baseURL}/api/hooks/shopify`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-shopify-topic": "orders/create",
        "x-shopify-shop-domain": SHOP,
        "x-shopify-hmac-sha256": createHmac("sha256", SECRET).update(body).digest("base64"),
        "x-shopify-webhook-id": webhookId,
      },
      body: new Uint8Array(bytes),
    });
    return { status: res.status, text: await res.text() };
  };
  const inbox = () =>
    sql<{ status: string }>("select status from webhook_inbox where store_id = $1", [store.id]);

  const changed = Buffer.from(body);
  changed[changed.length - 1] = 0x20;
  expect((await send(changed)).status).toBe(401);
  expect(await inbox()).toEqual([]);

  expect(await send(body)).toEqual({ status: 200, text: "" });
  expect(await send(body)).toEqual({ status: 200, text: "" });
  await expect.poll(inbox, { timeout: 30_000 }).toEqual([{ status: "skipped" }]);
});
