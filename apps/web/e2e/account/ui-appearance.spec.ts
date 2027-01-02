import { expect, test } from "@playwright/test";
import { UI_THEME_PRESETS, webTokensForTheme } from "@rakazo/ui-tokens";
import {
  captureScreenshot,
  completeOnboarding,
  openUserSettings,
  rpc,
  signup,
} from "../helpers/helpers";

test("sidebar list fades above the transparent footer and keeps the last row reachable", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await signup(page, `footer-scroll-${Date.now()}@rakazo.test`, "password12", "Demo User");
  await completeOnboarding(page);
  for (let index = 0; index < 20; index++) {
    await rpc(page, "bots/create", {
      name: `Demo chat ${index}`,
      description: "",
      notifyOnFinish: true,
      computerMode: "team",
    });
  }
  await page.reload();
  const sidebar = page.getByTestId("bots-sidebar");
  const footer = page.getByTestId("sidebar-footer");
  const list = sidebar.locator(".rk-scroll").first();
  const lastRow = list.getByRole("button", { name: /^Demo chat 19/ }).first();
  await expect(lastRow).toHaveCount(1);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((theme) => localStorage.setItem("rakazo.uiAppearance", theme), theme);
    await page.reload();
    await expect(lastRow).toHaveCount(1);
    // This card loads after the list and shortens it, which would move a list scrolled to its end.
    await expect(sidebar.getByTestId("onboarding-checklist")).toBeVisible();
    await expect(footer).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(footer).toHaveCSS("background-image", "none");
    await list.evaluate((el) => (el.scrollTop = (el.scrollHeight - el.clientHeight) / 2));
    await expect
      .poll(() =>
        list.evaluate((el) => parseFloat(getComputedStyle(el).getPropertyValue("--scroll-fade-b"))),
      )
      .toBeGreaterThan(20);
    const listBox = await list.boundingBox();
    const avatarBox = await page.getByTestId("user-menu-trigger").boundingBox();
    expect(listBox!.y + listBox!.height).toBeLessThan(avatarBox!.y);
    // Disabling animations fast-forwards the scroll timeline and removes its fade.
    const screenshotPath = testInfo.outputPath(`sidebar-footer-scrolled-${theme}.png`);
    await page.screenshot({ path: screenshotPath, animations: "allow" });
    await testInfo.attach(`sidebar-footer-scrolled-${theme}`, {
      contentType: "image/png",
      path: screenshotPath,
    });
    await list.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect
      .poll(() =>
        list.evaluate((el) => parseFloat(getComputedStyle(el).getPropertyValue("--scroll-fade-b"))),
      )
      .toBe(0);
    await lastRow.focus();
    await expect(lastRow).toBeFocused();
    await expect(lastRow).toBeInViewport();
    const rowBox = await lastRow.boundingBox();
    expect(rowBox!.y + rowBox!.height).toBeLessThan(avatarBox!.y);
  }
});

function expectedTheme(theme: "paper" | "nord", appearance: "light" | "dark") {
  const preset = UI_THEME_PRESETS.find(({ id }) => id === theme)!;
  return {
    theme,
    bg: webTokensForTheme(theme, appearance).background.toLowerCase(),
    radiusRem: Number.parseFloat(preset.radius),
  };
}

test("switching built-in themes updates colors and corner radius and persists across reload", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await signup(page, `ui-theme-${Date.now()}@rakazo.test`, "password12", "Demo User");
  await completeOnboarding(page);

  await openUserSettings(page);
  await expect(page.getByTestId("ui-theme-select")).toBeVisible();

  await page.getByTestId("ui-appearance-dark").click();
  await page.getByTestId("ui-theme-paper").click();
  await expect
    .poll(() =>
      page.evaluate(() => ({
        theme: document.documentElement.dataset.uiTheme,
        bg: getComputedStyle(document.documentElement).getPropertyValue("--background").trim(),
        radiusRem: Number.parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue("--radius"),
        ),
      })),
    )
    .toEqual(expectedTheme("paper", "dark"));

  await captureScreenshot(page, testInfo, "theme-picker-dark-paper");

  await page.getByTestId("ui-appearance-light").click();
  await page.getByTestId("ui-theme-nord").click();
  await expect
    .poll(() =>
      page.evaluate(() => ({
        theme: document.documentElement.dataset.uiTheme,
        bg: getComputedStyle(document.documentElement).getPropertyValue("--background").trim(),
        radiusRem: Number.parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue("--radius"),
        ),
      })),
    )
    .toEqual(expectedTheme("nord", "light"));

  await captureScreenshot(page, testInfo, "theme-picker-light-nord");

  await page.reload();
  await expect
    .poll(() =>
      page.evaluate(() => ({
        appearance: document.documentElement.dataset.theme,
        theme: document.documentElement.dataset.uiTheme,
      })),
    )
    .toEqual({ appearance: "light", theme: "nord" });
});

test("creating a custom theme applies live colors and persists across reload", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await signup(page, `custom-theme-${Date.now()}@rakazo.test`, "password12", "Demo User");
  await completeOnboarding(page);

  await openUserSettings(page);
  await page.getByTestId("ui-appearance-dark").click();
  await page.getByTestId("ui-theme-custom").click();
  await expect(page.getByTestId("custom-theme-popover")).toBeVisible();

  await page.getByTestId("custom-theme-bg-hex").fill("#0F1722");
  await page.getByTestId("custom-theme-surface-hex").fill("#1B2838");
  await page.getByTestId("custom-theme-accent-hex").fill("#F59E0B");

  await expect
    .poll(() =>
      page.evaluate(() => ({
        theme: document.documentElement.dataset.uiTheme,
        bg: getComputedStyle(document.documentElement).getPropertyValue("--background").trim(),
      })),
    )
    .toEqual({ theme: "custom", bg: "#0f1722" });

  await captureScreenshot(page, testInfo, "custom-theme-editor");

  await page.getByTestId("custom-theme-popover").getByRole("button", { name: "Done" }).click();
  await expect(page.getByTestId("custom-theme-popover")).toBeHidden();
  await captureScreenshot(page, testInfo, "custom-theme-applied");

  await page.reload();
  await expect
    .poll(() =>
      page.evaluate(() => ({
        theme: document.documentElement.dataset.uiTheme,
        bg: getComputedStyle(document.documentElement).getPropertyValue("--background").trim(),
      })),
    )
    .toEqual({ theme: "custom", bg: "#0f1722" });
});
