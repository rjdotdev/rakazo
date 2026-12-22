import { expect, test } from "@playwright/test";
import { captureScreenshot, completeOnboarding, signup } from "../helpers/helpers";

const source = (stop: string) =>
  `const App = () => (
  <Page title="Saturday plan">
    <Text>${stop}</Text>
  </Page>
);
export default App;`;

test("the owner opens an earlier version of a page and restores it", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await signup(page, `page-versions-${Date.now()}@rakazo.test`, "password12", "Planner");
  await completeOnboarding(page);
  const composer = page.getByRole("combobox", { name: /^Message/ });
  const send = async (args: object, reply: string) => {
    await composer.fill(`call save_page with ${JSON.stringify(args)}\nthen say ${reply}`);
    await composer.press("Enter");
    await expect(page.getByTestId("message-bot-bubble").filter({ hasText: reply })).toBeVisible({
      timeout: 30_000,
    });
  };
  await send({ title: "Saturday plan", source: source("Golf at ten") }, "Saved.");
  const card = page.getByTestId("page-card");
  await card.getByRole("button", { name: "Open Saturday plan" }).click();
  const pageId = new URL(page.url()).searchParams.get("page")!;
  // Saved from the composer docked under the open page, which updates in place.
  await send({ pageId, source: source("Hike at ten") }, "Changed.");

  const view = page.getByTestId("page-view");
  const shown = () =>
    page
      .locator('iframe[title="Saturday plan"]')
      .last()
      .contentFrame()
      .locator("iframe#preview")
      .contentFrame();
  await expect(shown().getByText("Hike at ten")).toBeVisible();
  await view.getByRole("button", { name: "Version history" }).click();
  await captureScreenshot(page, testInfo, "page-version-history");
  await page
    .getByRole("listitem")
    .getByRole("button", { name: /Saturday plan/ })
    .click();
  await expect(shown().getByText("Golf at ten")).toBeVisible();
  await captureScreenshot(page, testInfo, "page-earlier-version");

  await page.getByRole("button", { name: "Restore" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Restore" }).click();
  await expect(page.getByText(/^Restored the .+ version$/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Back to latest" })).toBeHidden();
  await expect(shown().getByText("Golf at ten")).toBeVisible();
  await captureScreenshot(page, testInfo, "page-version-restored");
});
