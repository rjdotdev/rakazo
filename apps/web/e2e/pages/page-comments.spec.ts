import type { FrameLocator, Page, Route } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { completeOnboarding, rpc, signup } from "../helpers/helpers";
import { scriptCommentEdits } from "../helpers/page-comment-script";

const TITLE = "Garden plan";
const SOURCE = `export default function Garden() {
  return <Page title="Garden plan" summary="A made-up weekly plan for a small vegetable bed.">
    <Section heading="Watering">
      <Text>Water twice a week.</Text>
    </Section>
    <Section heading="Planting">
      <Text>Sow the beans in May.</Text>
      <Text>Thin the carrots in June.</Text>
    </Section>
    <Section heading="Harvest">
      <Table columns={["Crop", "Week"]} rows={[["Beans", "30"], ["Carrots", "27"]]} />
    </Section>
  </Page>;
}`;

/** The page document, two sandboxed frames down. */
function pageFrame(page: Page) {
  return page
    .locator(`iframe[title="${TITLE}"]`)
    .last()
    .contentFrame()
    .locator("iframe#preview")
    .contentFrame();
}

test("an owner comments on parts of a page and the page changes in place", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await signup(page, `page-comments-${Date.now()}@rakazo.test`, "password12", "Garden Owner");
  await completeOnboarding(page);
  const composer = page.getByRole("combobox", { name: /^Message/ });
  await composer.fill(
    `call save_page with ${JSON.stringify({ title: TITLE, source: SOURCE })}\nthen say Done.`,
  );
  await composer.press("Enter");
  const card = page.getByTestId("page-card");
  await expect(card).toHaveCount(1, { timeout: 30_000 });
  await card.getByRole("button", { name: `Open ${TITLE}` }).click();
  const pageId = new URL(page.url()).searchParams.get("page")!;
  const view = page.getByTestId("page-view");
  const frame = pageFrame(page);
  await expect(frame.getByText("Water twice a week.")).toBeVisible();
  await scriptCommentEdits(page, pageId, {
    "Make it daily.": [{ find: "Water twice a week.", replace: "Water every morning." }],
    "Sow them earlier.": [{ find: "Sow the beans in May.", replace: "Sow the beans in April." }],
    "Be exact.": [{ find: "Beans", replace: "Broad beans" }],
  });

  // Leaving the frame's scroll where it is, a change lands without reloading the document.
  await frame.locator("body").evaluate((body) => {
    (body.ownerDocument.defaultView as unknown as { rkMarker: string }).rkMarker = "same document";
  });

  await view.getByRole("button", { name: "Comment", exact: true }).click();
  await frame.getByText("Water twice a week.").hover();
  await page.screenshot({ path: testInfo.outputPath("01-hover-outline.png") });
  await frame.getByText("Water twice a week.").click();
  const field = page.getByLabel("Your comment");
  await expect(field).toBeFocused();
  await field.fill("Make it daily.");
  await page.screenshot({ path: testInfo.outputPath("02-note-field.png") });

  // The round button sends this comment and anything queued with it.
  await page.getByRole("button", { name: "Send comments" }).click();
  await expect(frame.getByText("Water every morning.")).toBeVisible({ timeout: 30_000 });
  await expect(frame.getByText("Water twice a week.")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("03-applied-in-place.png") });
  expect(
    await frame.locator("body").evaluate((body) => {
      return (body.ownerDocument.defaultView as unknown as { rkMarker?: string }).rkMarker;
    }),
  ).toBe("same document");
  await expect(page.getByRole("status").filter({ hasText: /Updated|Page updated/ })).toBeVisible();

  // A change that lands ends comment mode; the next round starts it again.
  await expect(view.getByRole("button", { name: "Comment", exact: true })).toBeVisible();
  await view.getByRole("button", { name: "Comment", exact: true }).click();
  // Two queued comments go together, as one new version.
  await frame.getByText("Sow the beans in May.").click();
  await page.getByLabel("Your comment").fill("Sow them earlier.");
  await page.getByLabel("Your comment").press("Enter");
  await frame.getByText("Thin the carrots in June.").click();
  await page.getByLabel("Your comment").fill("Say when to stop thinning.");
  await page.getByLabel("Your comment").press("Enter");
  await expect(page.getByTestId("page-comment-pill")).toHaveText("2 comments");
  await page.screenshot({ path: testInfo.outputPath("04-queued-markers.png") });
  await page.getByTestId("page-comment-pill").click();
  await page.screenshot({ path: testInfo.outputPath("05-queue-list.png") });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(frame.getByText("Sow the beans in April.")).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: testInfo.outputPath("06-sent-all.png") });
  await expect(page.getByTestId("page-comment-pill")).toHaveCount(0);
  // A slow change shows where the bot is working until it lands.
  await view.getByRole("button", { name: "Comment", exact: true }).click();
  await frame.getByRole("cell", { name: "Beans" }).click();
  await page.getByLabel("Your comment").fill("Be exact.");
  await page.getByLabel("Your comment").press("Enter");
  await page.route("**/rpc/pages/sendComments", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    await route.fallback();
  });
  await page.getByTestId("page-comment-pill").click();
  await page.getByRole("button", { name: "Send 1 comment" }).click();
  await expect(frame.locator("[data-rk-bar]").first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("07-working.png") });
  await expect(frame.getByRole("cell", { name: "Broad beans" })).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: testInfo.outputPath("08-table-row-changed.png") });
  const detail = await rpc<{ currentVersion: number }>(page, "pages/get", { pageId });
  expect(detail.currentVersion).toBe(4);
});

const FINANCE_TITLE = "Cash flow";
const FINANCE = `export default function CashFlow() {
  return <Page width="wide" title="Cash flow" summary="Made-up monthly figures for a small studio, to show how a page looks.">
    <Section heading="This month">
      <Metrics metrics={[{ value: "$48,200", label: "Cash in" }, { value: "$31,900", label: "Cash out" }, { value: "$16,300", label: "Net", tone: "success" }]} />
    </Section>
    <Section heading="Balance over the year">
      <LineChart points={[{ label: "Jan", value: 21 }, { label: "Mar", value: 24 }, { label: "May", value: 23 }, { label: "Jul", value: 29 }, { label: "Sep", value: 33 }, { label: "Nov", value: 38 }]} floor={0} labels={["Balance"]} unit="k" />
    </Section>
    <Section heading="Largest costs">
      <Table columns={["Cost", "Amount"]} rows={[["Rent", "$9,000"], ["Payroll", "$17,400"], ["Software", "$2,100"]]} />
      <Text>Payroll is the biggest cost and grows every spring.</Text>
    </Section>
  </Page>;
}`;

/** Waits for the page's own finite animations (a chart drawing its line in) to end. */
const settled = (frame: FrameLocator) =>
  expect
    .poll(() =>
      frame.locator("body").evaluate(
        () =>
          document.getAnimations().filter((animation) => {
            const end = animation.effect?.getComputedTiming().endTime ?? 0;
            return animation.playState === "running" && Number.isFinite(Number(end));
          }).length,
      ),
    )
    .toBe(0);

const financeFrame = (page: Page) =>
  page
    .locator(`iframe[title="${FINANCE_TITLE}"]`)
    .last()
    .contentFrame()
    .locator("iframe#preview")
    .contentFrame();

test("a finance page: every kind of block, a text selection, and what goes wrong", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await signup(page, `page-finance-${Date.now()}@rakazo.test`, "password12", "Studio Owner");
  await completeOnboarding(page);
  const composer = page.getByRole("combobox", { name: /^Message/ });
  await composer.fill(
    `call save_page with ${JSON.stringify({ title: FINANCE_TITLE, source: FINANCE })}\nthen say Done.`,
  );
  await composer.press("Enter");
  const card = page.getByTestId("page-card");
  await expect(card).toHaveCount(1, { timeout: 30_000 });
  await card.getByRole("button", { name: `Open ${FINANCE_TITLE}` }).click();
  const pageId = new URL(page.url()).searchParams.get("page")!;
  const detail = await rpc<{ botId: string }>(page, "pages/get", { pageId });
  const frame = financeFrame(page);
  await scriptCommentEdits(page, pageId, {
    "Call this Profit.": [{ find: 'label: "Net"', replace: 'label: "Profit"' }],
    "Name the line Cash balance.": [
      { find: 'labels={["Balance"]}', replace: 'labels={["Cash balance"]}' },
    ],
    "Break software out by month.": {
      edits: [{ find: "No such line on the page", replace: "Software by month" }],
      say: "1: could not",
    },
    "Say rises, not grows.": [
      {
        find: "Payroll is the biggest cost and grows every spring.",
        replace: "Payroll is the biggest cost and rises each spring.",
      },
    ],
  });
  const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
  await expect(frame.getByText("$48,200")).toBeVisible();
  await settled(frame);
  await shot("01-open");
  await frame.getByText("$16,300").hover();
  await shot("02-pointer-on-page");

  const commentButton = page
    .getByTestId("page-view")
    .getByRole("button", { name: "Comment", exact: true });
  await commentButton.hover();
  await shot("03-hover-comment-button");
  await commentButton.click();
  await expect(page.getByRole("button", { name: "Commenting" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await shot("04-comment-mode-on");
  await page.mouse.move(640, 20);
  await shot("05-mode-on-nothing-hovered");
  await frame.getByText("$16,300").hover();
  await shot("06-hover-block");

  // A metric, with the whole change to make in its note.
  await frame.getByText("$16,300").click();
  const field = page.getByLabel("Your comment");
  await expect(field).toBeFocused();
  await shot("07-pinned-input");
  await field.fill("Call this Profit.");
  await shot("08-typing");
  await page.getByRole("button", { name: "Send comments" }).hover();
  await shot("09-hover-send");
  await page.getByLabel("Your comment").press("Enter");

  // Words picked inside a paragraph.
  await frame.getByText("grows every spring").scrollIntoViewIfNeeded();
  await frame.getByText("grows every spring").selectText();
  await frame.getByText("grows every spring").dispatchEvent("mouseup");
  await page.getByLabel("Your comment").fill("Say rises, not grows.");
  await page.getByLabel("Your comment").press("Enter");

  // A chart.
  await frame
    .locator(".rk-section", { hasText: "Balance over the year" })
    .click({ position: { x: 500, y: 200 } });
  await page.getByLabel("Your comment").fill("Name the line Cash balance.");
  await page.getByLabel("Your comment").press("Enter");
  await expect(page.getByTestId("page-comment-pill")).toHaveText("3 comments");
  await expect(frame.locator(".rk-badge:not([hidden])")).toHaveCount(3);
  await shot("extra-three-queued");

  const slow = async (route: Route) => {
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    await route.fallback();
  };
  await page.route("**/rpc/pages/sendComments", slow);
  await page.getByTestId("page-comment-pill").click();
  await shot("extra-queue-list");
  await page.getByRole("button", { name: "Send 3 comments" }).click();
  await expect(frame.locator("[data-rk-bar]").first()).toBeVisible();
  await shot("10-working-skeletons");
  await expect(frame.getByText("$16,300")).toBeVisible();
  await shot("11-working-others-readable");
  await expect(frame.getByText("Profit")).toBeVisible({ timeout: 30_000 });
  await shot("12-result-highlights");
  await frame.locator("body").evaluate(() => scrollTo(0, 0));
  await shot("13-result-where-the-number-changed");
  await expect(frame.locator(".rk-flash")).toHaveCount(0, { timeout: 10_000 });
  await shot("14-settled");
  await page.unroute("**/rpc/pages/sendComments", slow);

  await page.getByTestId("page-view").getByRole("button", { name: "Comment", exact: true }).click();
  // A question gets an answer, not an edit: it shows as a reply, with the choice to change anyway.
  await frame.getByRole("cell", { name: "Software" }).click();
  await page.getByLabel("Your comment").fill("Is software really that low?");
  await page.getByLabel("Your comment").press("Enter");
  await page.getByTestId("page-comment-pill").click();
  await page.getByRole("button", { name: "Send 1 comment" }).click();
  await expect(page.getByRole("button", { name: "Make the change" })).toBeVisible({
    timeout: 30_000,
  });
  await shot("extra-15-answered-with-make-the-change");
  await page.getByRole("button", { name: "Dismiss" }).click();
  await expect(page.getByRole("button", { name: "Make the change" })).toHaveCount(0);
  await expect(page.getByTestId("page-comment-pill")).toHaveCount(0);

  // A change the bot cannot make is a quiet line with a way to try again; the page stays as it is.
  await frame.getByRole("cell", { name: "Software" }).click();
  await page.getByLabel("Your comment").fill("Break software out by month.");
  await page.getByLabel("Your comment").press("Enter");
  await page.getByTestId("page-comment-pill").click();
  await page.getByRole("button", { name: "Send 1 comment" }).click();
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible({ timeout: 45_000 });
  await settled(frame);
  await shot("extra-18-could-not");

  // Another change moves a commented row: its marker follows without a word.
  await frame.getByRole("cell", { name: "Payroll" }).click();
  await page.getByLabel("Your comment").fill("Is payroll right?");
  await page.getByLabel("Your comment").press("Enter");
  const swapped = (text: string) =>
    text.replace(
      '["Rent", "$9,000"], ["Payroll", "$17,400"]',
      '["Payroll", "$17,400"], ["Rent", "$9,000"]',
    );
  await rpc(page, "threads/send", {
    botId: detail.botId,
    text: `call save_page with ${JSON.stringify({
      pageId,
      edits: [
        {
          find: '["Rent", "$9,000"], ["Payroll", "$17,400"]',
          replace: '["Payroll", "$17,400"], ["Rent", "$9,000"]',
        },
      ],
    })}\nthen say Swapped two rows.`,
    clientNonce: `finance-swap-${Date.now()}`,
  });
  await expect(frame.locator("tbody tr").first()).toContainText("Payroll", { timeout: 30_000 });
  await expect(frame.locator(".rk-badge:not([hidden])")).toHaveCount(2);
  const row = await frame.locator("tbody tr").first().boundingBox();
  const badge = await frame.locator(".rk-badge", { hasText: "2" }).boundingBox();
  expect(Math.abs(badge!.y - row!.y)).toBeLessThan(row!.height);
  // The list is open from the step before: close it and keep the pointer off the page for the shot.
  await page.getByTestId("page-comment-pill").click();
  await expect(page.getByRole("button", { name: "Remove comment 2" })).toHaveCount(0);
  await page.mouse.move(640, 20);
  await settled(frame);
  await shot("extra-16-badge-moved-with-its-row");
  await page.getByTestId("page-comment-pill").click();
  await page.getByRole("button", { name: "Remove comment 2" }).click();

  // Someone else removes that whole section: the page swaps in place and the comment, with no
  // block or section left to move to, says its spot is gone and offers the page instead.
  const costs = FINANCE.slice(
    FINANCE.indexOf('<Section heading="Largest costs">'),
    FINANCE.indexOf("</Section>", FINANCE.indexOf('<Section heading="Largest costs">')) +
      "</Section>".length,
  ).replace("grows every spring", "rises each spring");
  const costsNow = swapped(costs);
  await rpc(page, "threads/send", {
    botId: detail.botId,
    text: `call save_page with ${JSON.stringify({
      pageId,
      edits: [{ find: costsNow, replace: "" }],
    })}\nthen say Removed the costs.`,
    clientNonce: `finance-other-${Date.now()}`,
  });
  await expect(frame.getByText("Largest costs")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByText("Its spot was removed. Send it for the whole page?")).toBeVisible();
  await page.mouse.move(640, 20);
  await settled(frame);
  await shot("extra-17-spot-removed");

  // Escape leaves comment mode and keeps the page open.
  // An open list of comments closes first; then Escape leaves the mode and keeps the page open.
  await expect(async () => {
    await page.getByRole("button", { name: "Commenting" }).focus();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Comment", exact: true })).toHaveAttribute(
      "aria-pressed",
      "false",
      { timeout: 1_500 },
    );
  }).toPass({ timeout: 15_000 });
  await expect(page.getByTestId("page-view")).toBeVisible();
  await shot("extra-19-escape-leaves-comment-mode");
});
