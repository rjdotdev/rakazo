import type { FrameLocator, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { captureScreenshot, completeOnboarding, rpc, signup } from "../helpers/helpers";
import { saveAsBot } from "../helpers/page-bot-save";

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

async function sendComments(page: Page, frame: FrameLocator, workingText?: string) {
  const markers = frame.locator(".rk-mark");
  await expect(markers.first()).toBeVisible();
  if (workingText)
    await page.route(
      "**/rpc/pages/sendComments",
      async (route) => {
        await expect(frame.locator(".rk-skel").first()).toBeVisible();
        await expect(frame.getByText(workingText, { exact: true })).toBeVisible();
        await route.fallback();
      },
      { times: 1 },
    );
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(markers).toHaveCount(0, { timeout: 45_000 });
  await expect(page.getByTestId("page-comment-pill")).toHaveCount(0, { timeout: 30_000 });
}

// The scripted bot answers a comment turn in the chat without changing the page, so a change is
// the bot's own save, made once the comments' turn has ended. Edits made to a comment's block by
// a comment turn are held to its spots by the server, which the Postgres suites cover.
test("an owner comments on parts of a page and the page changes in place", async ({ page }) => {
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
  const { botId } = await rpc<{ botId: string }>(page, "pages/get", { pageId });

  // Leaving the frame's scroll where it is, a change lands without reloading the document.
  await frame.locator("body").evaluate((body) => {
    (body.ownerDocument.defaultView as unknown as { rkMarker: string }).rkMarker = "same document";
  });

  await view.getByRole("button", { name: "Comment", exact: true }).click();
  await frame.getByText("Water twice a week.").hover();
  await frame.getByText("Water twice a week.").click();
  const field = page.getByLabel("Your comment");
  await expect(field).toBeFocused();
  await field.fill("Make it daily.");
  await captureScreenshot(page, test.info(), "page-note");

  // The round button queues the comment; the composer's send sends the queue.
  await page.getByRole("button", { name: "Add a comment" }).click();
  await sendComments(page, frame);
  await saveAsBot(page, botId, pageId, [
    { find: "Water twice a week.", replace: "Water every morning." },
  ]);
  await expect(frame.getByText("Water every morning.")).toBeVisible({ timeout: 30_000 });
  await expect(frame.getByText("Water twice a week.")).toHaveCount(0);
  expect(
    await frame.locator("body").evaluate((body) => {
      return (body.ownerDocument.defaultView as unknown as { rkMarker?: string }).rkMarker;
    }),
  ).toBe("same document");

  // An answer in the chat leaves comment mode on for the next round.
  await expect(page.getByRole("button", { name: "Commenting" })).toBeVisible();
  // Two queued comments go together, as one new version.
  await frame.getByText("Sow the beans in May.").click();
  await page.getByLabel("Your comment").fill("Sow them earlier.");
  await page.getByLabel("Your comment").press("Enter");
  await frame.getByText("Thin the carrots in June.").click();
  await page.getByLabel("Your comment").fill("Say when to stop thinning.");
  await page.getByLabel("Your comment").press("Enter");
  await expect(page.getByTestId("page-comment-pill")).toHaveText("2 comments");
  await sendComments(page, frame);
  await saveAsBot(page, botId, pageId, [
    { find: "Sow the beans in May.", replace: "Sow the beans in April." },
  ]);
  await expect(frame.getByText("Sow the beans in April.")).toBeVisible({ timeout: 30_000 });
  // A slow send shows where the bot is working until its turn ends.
  await frame.getByRole("cell", { name: "Beans" }).click();
  await page.getByLabel("Your comment").fill("Be exact.");
  await page.getByLabel("Your comment").press("Enter");
  await sendComments(page, frame, "Beans");
  await saveAsBot(page, botId, pageId, [{ find: "Beans", replace: "Broad beans" }]);
  await expect(frame.getByRole("cell", { name: "Broad beans" })).toBeVisible({ timeout: 30_000 });
  const detail = await rpc<{ currentVersion: number }>(page, "pages/get", { pageId });
  expect(detail.currentVersion).toBe(4);

  await frame.getByText("Water every morning.").click();
  await field.fill("Earlier.");
  await field.press("Enter");
  await expect(page.getByTestId("page-comment-pill")).toBeVisible();
  await page.evaluate(() => {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const request = new Request(input, init);
      if (new URL(request.url).pathname !== "/rpc/pages/sendComments") return original(request);
      document.body.dataset.comments = "sending";
      return new Promise<Response>((_, reject) => {
        request.signal.addEventListener("abort", () => {
          document.body.dataset.comments = "closed";
          reject(request.signal.reason);
        });
      });
    };
  });
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator("body")).toHaveAttribute("data-comments", "sending");
  await view.getByRole("button", { name: "Close page" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-comments", "closed");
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
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.emulateMedia({ colorScheme: "dark" });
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
  await expect(frame.getByText("$48,200")).toBeVisible();
  await settled(frame);
  await frame.getByText("$16,300").hover();

  const commentButton = page
    .getByTestId("page-view")
    .getByRole("button", { name: "Comment", exact: true });
  await commentButton.hover();
  await commentButton.click();
  await expect(page.getByRole("button", { name: "Commenting" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.mouse.move(640, 20);
  await frame.getByText("$16,300").hover();

  // A metric, with the whole change to make in its note.
  await frame.getByText("$16,300").click();
  const field = page.getByLabel("Your comment");
  await expect(field).toBeFocused();
  await field.fill("Call this Profit.");
  await page.getByRole("button", { name: "Add a comment" }).hover();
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
  await captureScreenshot(page, test.info(), "page-queued");

  await sendComments(page, frame, "$16,300");
  await saveAsBot(page, detail.botId, pageId, [
    { find: 'label: "Net"', replace: 'label: "Profit"' },
    { find: 'labels={["Balance"]}', replace: 'labels={["Cash balance"]}' },
    {
      find: "Payroll is the biggest cost and grows every spring.",
      replace: "Payroll is the biggest cost and rises each spring.",
    },
  ]);
  await expect(frame.getByText("Profit")).toBeVisible({ timeout: 30_000 });
  await frame.locator("body").evaluate(() => scrollTo(0, 0));
  await expect(frame.locator(".rk-flash")).toHaveCount(0, { timeout: 10_000 });

  // A question gets an answer in the page chat, not an edit: the comment just finishes.
  await frame.getByRole("cell", { name: "Software" }).click();
  await page.getByLabel("Your comment").fill("Is software really that low?");
  await page.getByLabel("Your comment").press("Enter");
  await sendComments(page, frame);
  await settled(frame);

  // Another change above the table pushes it down: the marker follows its row without a word.
  await frame.getByRole("cell", { name: "Payroll" }).click();
  await page.getByLabel("Your comment").fill("Is payroll right?");
  await page.getByLabel("Your comment").press("Enter");
  await rpc(page, "threads/send", {
    botId: detail.botId,
    text: `call save_page with ${JSON.stringify({
      pageId,
      edits: [{ find: 'label: "Cash in"', replace: 'label: "Cash in from clients this month"' }],
    })}\nthen say Renamed a label.`,
    clientNonce: `finance-label-${Date.now()}`,
  });
  await expect(frame.getByText("Cash in from clients this month")).toBeVisible({ timeout: 30_000 });
  await expect(frame.locator(".rk-badge:not([hidden])")).toHaveCount(1);
  const row = await frame.getByRole("row", { name: /Payroll/ }).boundingBox();
  const badge = await frame.locator(".rk-badge", { hasText: "1" }).boundingBox();
  expect(Math.abs(badge!.y - row!.y)).toBeLessThan(row!.height);
  await page.mouse.move(640, 20);
  await settled(frame);

  // Someone else removes that whole section: the page swaps in place and the comment's marker
  // goes, with no block to move to; the comment itself stays queued.
  const costs = FINANCE.slice(
    FINANCE.indexOf('<Section heading="Largest costs">'),
    FINANCE.indexOf("</Section>", FINANCE.indexOf('<Section heading="Largest costs">')) +
      "</Section>".length,
  ).replace("grows every spring", "rises each spring");
  await rpc(page, "threads/send", {
    botId: detail.botId,
    text: `call save_page with ${JSON.stringify({
      pageId,
      edits: [{ find: costs, replace: "" }],
    })}\nthen say Removed the costs.`,
    clientNonce: `finance-other-${Date.now()}`,
  });
  await expect(frame.getByText("Largest costs")).toHaveCount(0, { timeout: 30_000 });
  await expect(frame.locator(".rk-badge:not([hidden])")).toHaveCount(0);
  await expect(page.getByTestId("page-comment-pill")).toHaveText("1 comment");
  await page.mouse.move(640, 20);
  await settled(frame);

  // Escape leaves the mode and keeps the page open.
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
});
