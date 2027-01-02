import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { captureScreenshot, completeOnboarding, signup } from "../helpers/helpers";

// Cached public catalog artwork keeps visual coverage offline and repeatable.
const apps = ["gmail", "notion", "github"];
const catalogApps = ["gmail", "obscure-app", "notion", "github"];

test("app suggestions show the logos of familiar apps only", async ({ page }, testInfo) => {
  for (const app of catalogApps) {
    await page.route(`https://logos.composio.dev/api/${app}`, (route) =>
      route.fulfill({
        contentType: "image/svg+xml",
        body: readFileSync(
          new URL(
            `../fixtures/app-marks/${app === "obscure-app" ? "notion" : app}.svg`,
            import.meta.url,
          ),
        ),
      }),
    );
  }
  await page.route("**/rpc/connections/catalog", (route) =>
    route.fulfill({
      json: {
        json: catalogApps.map((slug) => ({
          connectorId: "composio",
          slug,
          name: slug,
          connected: false,
          noAuth: false,
          logo: `https://logos.composio.dev/api/${slug}`,
        })),
      },
    }),
  );
  await signup(page, `app-marks-${Date.now()}@rakazo.test`, "password12", "Demo User");
  await completeOnboarding(page);
  const footer = page.getByTestId("sidebar-footer");
  const pill = footer.getByRole("button", { name: "Connect apps", exact: true });
  const tiles = pill.locator('span[aria-hidden="true"] > span');
  await expect(tiles).toHaveCount(3);
  const images = tiles.locator("img");
  await expect(images).toHaveCount(apps.length);
  for (const index of apps.keys()) {
    await expect(images.nth(index)).toHaveAttribute(
      "src",
      `https://logos.composio.dev/api/${apps[index]}`,
    );
    await expect
      .poll(() => images.nth(index).evaluate((el) => (el as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
  }
  await captureScreenshot(page, testInfo, "app-marks");
});
