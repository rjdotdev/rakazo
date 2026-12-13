import { expect, test } from "@playwright/test";
import { captureScreenshot } from "../helpers/helpers";

const overflowing = (elements: Element[]) =>
  elements.filter((element) => element.scrollWidth > element.clientWidth).length;

for (const width of [1280, 375]) {
  const touch = width < 1280;
  test.describe(`${width}px in-chat cart`, () => {
    test.use({
      viewport: { width, height: touch ? 812 : 900 },
      hasTouch: touch,
      isMobile: touch,
    });
    for (const theme of ["light", "dark"]) {
      test(`adds items across stores, uses menus, checks out, and handles Needs your input + Cancel checkout in ${theme}`, async ({
        page,
      }, testInfo) => {
        await page.route("https://images.example.test/**", async (route) =>
          route.fulfill({
            response: await page.request.get(new URL(route.request().url()).pathname),
          }),
        );
        await page.goto(`/e2e/fixtures/cart.html?theme=${theme}`);
        const carousel = page.getByRole("list", { name: "Products" });
        const cards = carousel.getByRole("listitem");
        await expect(cards).toHaveCount(7);
        await expect(page.getByTestId("chat-cart-button")).toHaveCount(0);

        // Add items from two stores via product card buttons.
        await page
          .getByRole("button", { name: "Add Trail tumbler 30 oz with straw lid to cart" })
          .click();
        await expect(page.getByTestId("chat-cart-button")).toBeVisible();
        await expect(page.getByTestId("chat-cart-button")).toContainText("1");

        const mug = cards.filter({ hasText: "Metro travel mug 16 oz" });
        await mug.evaluate((el) => el.scrollIntoView({ inline: "center", block: "nearest" }));
        await page.getByRole("button", { name: "Add Metro travel mug 16 oz to cart" }).click();
        await expect(page.getByTestId("chat-cart-button")).toContainText("2");

        await carousel.evaluate((el) => el.scrollTo({ left: 0 }));
        expect(await cards.evaluateAll(overflowing)).toBe(0);
        await captureScreenshot(page, testInfo, `cart-cards-${width}-${theme}`);

        // Open the cart sheet and check grouping across stores, menus, and totals.
        await page.getByTestId("chat-cart-button").click();
        const sheet = page.getByTestId("chat-cart-sheet");
        await expect(sheet).toBeVisible();
        await expect(sheet).toContainText("Trail Supply");
        await expect(sheet).toContainText("Metro Goods");
        await expect(page.getByTestId("cart-estimated-total")).toHaveText("$54.00");

        // Increase quantity of Trail tumbler from 1 -> 2 and verify live totals update.
        await sheet
          .getByRole("button", { name: "Increase quantity of Trail tumbler 30 oz with straw lid" })
          .click();
        await expect(page.getByTestId("cart-estimated-total")).toHaveText("$78.00");
        await captureScreenshot(page, testInfo, `cart-sheet-${width}-${theme}`);

        // Verify per-item menu holds Remove.
        await sheet.getByRole("button", { name: "Actions for Metro travel mug 16 oz" }).click();
        await expect(page.getByRole("menuitem", { name: "Remove" })).toBeVisible();
        await page.keyboard.press("Escape");

        // Trigger checkout — closes sheet directly back to chat and sends multi-store request.
        await page.getByTestId("cart-checkout-button").click();
        await expect(sheet).toHaveCount(0);
        await expect(
          page.getByText(/Check out my cart \(3 items across 2 stores\):/),
        ).toBeVisible();

        // Header Cart button shows Needs your input indicator; reopen cart to verify status & Cancel checkout menu.
        await expect(page.getByTestId("chat-cart-needs-input-dot")).toBeVisible();
        await page.getByTestId("chat-cart-button").click();
        await expect(sheet).toContainText("Needs your input");
        await expect(sheet).toContainText("Checking out…");
        await expect(page.getByTestId("cart-return-to-chat-button")).toBeVisible();

        // Open header overflow menu showing Cancel checkout & Clear cart.
        await page.getByTestId("cart-header-menu-trigger").click();
        await expect(page.getByTestId("cart-cancel-checkout-item")).toBeVisible();
        await expect(page.getByTestId("cart-clear-item")).toBeVisible();
        await captureScreenshot(page, testInfo, `cart-needs-input-${width}-${theme}`);

        // Cancel checkout resets items back to editable idle state.
        await page.getByTestId("cart-cancel-checkout-item").click();
        await expect(sheet).not.toContainText("Needs your input");
        await expect(page.getByTestId("cart-checkout-button")).toBeVisible();
      });
    }
  });
}
