import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { captureScreenshot, completeOnboarding, rpc, signup } from "../helpers/helpers";

/** The page document, two sandboxed frames down. */
function pageFrame(page: Page, title: string) {
  return page
    .locator(`iframe[title="${title}"]`)
    .last()
    .contentFrame()
    .locator("iframe#preview")
    .contentFrame();
}

async function openNewPage(page: Page, title: string, source: string) {
  await page.setViewportSize({ width: 1280, height: 860 });
  await signup(page, `page-comments-${Date.now()}@rakazo.test`, "password12", "Page Owner");
  await completeOnboarding(page);
  const composer = page.getByRole("combobox", { name: /^Message/ });
  await composer.fill(`call save_page with ${JSON.stringify({ title, source })}\nthen say Done.`);
  await composer.press("Enter");
  const card = page.getByTestId("page-card");
  await expect(card).toHaveCount(1, { timeout: 30_000 });
  await card.getByRole("button", { name: `Open ${title}` }).click();
  const pageId = new URL(page.url()).searchParams.get("page")!;
  const { botId } = await rpc<{ botId: string }>(page, "pages/get", { pageId });
  /** The bot saves edits of its own, in a turn that no comments started. */
  const saveAsBot = (edits: { find: string; replace: string }[]) =>
    rpc(page, "threads/send", {
      botId,
      text: `call save_page with ${JSON.stringify({ pageId, edits })}\nthen say Done.`,
      clientNonce: `bot-save-${Date.now()}`,
    });
  return { frame: pageFrame(page, title), view: page.getByTestId("page-view"), saveAsBot };
}

const pill = (page: Page, count: number) =>
  page.getByRole("button", { name: count === 1 ? "1 comment" : `${count} comments`, exact: true });

async function writeComment(page: Page, words: string) {
  const field = page.getByPlaceholder("Add a comment");
  await expect(field).toBeFocused();
  await field.fill(words);
  await field.press("Enter");
  await expect(page.getByRole("button", { name: `Edit comment: ${words}` })).toBeVisible();
}

const GARDEN = `export default function Garden() {
  return <Page title="Garden plan" summary="A made-up weekly plan for a small vegetable bed.">
    <Section heading="Watering">
      <Text>Water twice a week.</Text>
    </Section>
    <Section heading="Planting">
      <Text>Sow the beans in May.</Text>
      <Text>Thin the carrots in June.</Text>
    </Section>
  </Page>;
}`;

// The scripted bot answers comments in the chat without changing the page, so each change here is
// a save of its own. What a comment turn may change is covered by the server's suites.
test("an owner's comments go out with one message and the next version takes over in place", async ({
  page,
}) => {
  const { frame, view, saveAsBot } = await openNewPage(page, "Garden plan", GARDEN);
  await expect(frame.getByText("Water twice a week.")).toBeVisible();
  await view.getByRole("button", { name: "Comment on a part" }).click();
  await expect(page.getByText("Click anything to comment")).toBeVisible();

  await frame.getByText("Water twice a week.").click();
  await writeComment(page, "Make it daily.");
  await frame.getByText("Sow the beans in May.").click();
  await writeComment(page, "Sow them earlier.");
  await expect(pill(page, 2)).toBeVisible();
  await expect(frame.locator(".rk-commented")).toHaveCount(2);
  await captureScreenshot(page, test.info(), "page-two-comments");

  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(pill(page, 2)).toHaveCount(0, { timeout: 30_000 });
  await expect(view.getByRole("button", { name: "Comment on a part" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(frame.locator(".rk-commented")).toHaveCount(0);

  await saveAsBot([{ find: "Water twice a week.", replace: "Water every morning." }]);
  await expect(frame.getByText("Water every morning.")).toBeVisible({ timeout: 30_000 });
  await expect(frame.getByText("Water twice a week.")).toHaveCount(0);
});

const STUDIO = `const costs = [["Rent", "$9,000"], ["Payroll", "$17,400"]];
export default function CashFlow() {
  return <Page width="wide" title="Cash flow" summary="Made-up monthly figures for a small studio.">
    <Section heading="This month">
      <Metrics metrics={[{ value: "$48,200", label: "Cash in" }, { value: "$16,300", label: "Net" }]} />
      <Text>Payroll is the biggest cost and grows every spring.</Text>
    </Section>
    <Section heading="Largest costs">
      <Table columns={["Cost", "Amount"]} rows={costs} />
    </Section>
  </Page>;
}`;

test("comments on a figure, words and a row follow their blocks and wait when one is gone", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  const { frame, view, saveAsBot } = await openNewPage(page, "Cash flow", STUDIO);
  await expect(frame.getByText("$16,300")).toBeVisible();
  await view.getByRole("button", { name: "Comment on a part" }).click();

  await frame.getByText("$16,300").click();
  await writeComment(page, "Call this Profit.");
  // Dragged past the end of the line, which also gives the page the focus it needs to be heard.
  const sentence = (await frame.getByText("grows every spring").boundingBox())!;
  const middle = sentence.y + sentence.height / 2;
  await page.mouse.move(sentence.x + 220, middle);
  await page.mouse.down();
  await page.mouse.move(sentence.x + 420, middle, { steps: 5 });
  await page.mouse.up();
  await frame.getByRole("button", { name: "Comment", exact: true }).click();
  await writeComment(page, "Say rises.");
  await frame.getByRole("cell", { name: "Payroll" }).click();
  await writeComment(page, "Is this right?");
  await expect(pill(page, 3)).toBeVisible();
  await captureScreenshot(page, test.info(), "page-comments-dark");

  // A longer summary pushes every block down, and the outlines go with them.
  await saveAsBot([{ find: "for a small studio.", replace: "for a small studio in the city." }]);
  await expect(frame.getByText("in the city.")).toBeVisible({ timeout: 30_000 });
  await expect(frame.locator(".rk-commented")).toHaveCount(3);

  await saveAsBot([{ find: '<Table columns={["Cost", "Amount"]} rows={costs} />', replace: "" }]);
  await expect(frame.getByRole("cell", { name: "Payroll" })).toHaveCount(0, { timeout: 30_000 });
  await expect(frame.locator(".rk-commented")).toHaveCount(2);
  await expect(
    page.getByText("A commented part changed. Pick it again or remove it."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await pill(page, 3).click();
  await expect(page.getByRole("button", { name: "Pick again" })).toHaveCount(1);
  await page.getByRole("button", { name: /^Remove comment: .*Payroll/ }).click();
  await expect(page.getByRole("button", { name: "Pick again" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(pill(page, 2)).toBeVisible();

  await view.getByRole("button", { name: "Done commenting" }).focus();
  await page.keyboard.press("Escape");
  await expect(view.getByRole("button", { name: "Comment on a part" })).toBeVisible();
  await expect(view).toBeVisible();
});
