import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { API_DOWN_WEB_PORT, startWeb, waitFor } from "./stack";

// Spec 0008 AC-23. The web server itself reads `/me`, so the browser can't fake the
// answer: this runs a second web app against a made up API that answers 500, then 401.
test("when /me fails the app shows an error page, and Retry loads it again", async ({ page }) => {
  let status = 500;
  const api = createServer((_req, res) => {
    res.writeHead(status, { "content-type": "application/json" }).end("{}");
  });
  await new Promise<void>((r) => api.listen(0, r));
  const web = startWeb(API_DOWN_WEB_PORT, (api.address() as AddressInfo).port);
  try {
    const origin = `http://localhost:${API_DOWN_WEB_PORT}`;
    await waitFor(`${origin}/healthz`, web);
    for (const path of ["/", "/account/security"]) {
      await page.goto(origin + path);
      await expect(page.getByText("The app could not be loaded")).toBeVisible();
    }
    status = 401;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
  } finally {
    web.child.kill("SIGTERM");
    api.closeAllConnections();
    api.close();
  }
});
