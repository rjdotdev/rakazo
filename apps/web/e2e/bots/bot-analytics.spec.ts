import { expect, test } from "@playwright/test";
import { captureScreenshot } from "../helpers/helpers";

test("an owner sees counts, no invented hours, then the formula after setting an estimate", async ({
  page,
}, testInfo) => {
  await page.goto("/e2e/fixtures/bot-analytics.html");
  await expect(page.getByText("Active users", { exact: true })).toBeVisible();
  await expect(page.getByText("No time estimate yet", { exact: false })).toBeVisible();
  await expect(page.getByTestId("hours-saved-formula")).toHaveCount(0);
  await captureScreenshot(page, testInfo, "1-no-estimate");

  await page.getByLabel("Minutes saved per request").fill("15");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("hours-saved-formula")).toHaveText(
    "48 completed requests × 15 min ÷ 60 = 12 h",
  );
  await captureScreenshot(page, testInfo, "2-estimate-set-30-days");

  await page.getByRole("combobox", { name: "Time range" }).click();
  await page.getByRole("option", { name: "Last 90 days" }).click();
  await expect(page.getByTestId("hours-saved-formula")).toHaveText(
    "130 completed requests × 15 min ÷ 60 = 32.5 h",
  );
  await captureScreenshot(page, testInfo, "3-range-90-days");

  await page.getByRole("button", { name: "Clear" }).click();
  await expect(page.getByTestId("hours-saved-formula")).toHaveCount(0);
  await expect(page.getByText("No time estimate yet", { exact: false })).toBeVisible();
});

test("a failed read shows an error and Try again recovers", async ({ page }, testInfo) => {
  await page.goto("/e2e/fixtures/bot-analytics.html?fail=1");
  await expect(page.getByRole("alert")).toBeVisible();
  await captureScreenshot(page, testInfo, "4-load-failed");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("Active users", { exact: true })).toBeVisible();
  await captureScreenshot(page, testInfo, "5-recovered");
});
