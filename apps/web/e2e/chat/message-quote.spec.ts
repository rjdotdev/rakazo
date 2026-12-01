import type { Locator, Page, Route } from "@playwright/test";
import { expect, test } from "@playwright/test";
import {
  activeBotId,
  captureScreenshot,
  completeOnboarding,
  expectStoredSend,
  rpc,
  signup,
} from "../helpers/helpers";

/**
 * Build a real browser Selection over `startNeedle` … `endNeedle` inside `scope`
 * (a row for same-message picks, the transcript for cross-message picks), then
 * fire a trusted mouseup over the transcript so the app re-reads the selection.
 * A lone mouse.up keeps the selection alive — a mousedown would clear it first.
 * Pass `release: false` to exercise the selectionchange-only path instead.
 */
async function selectAndRelease(
  page: Page,
  scope: Locator,
  startNeedle: string,
  endNeedle = startNeedle,
  options: { release?: boolean } = {},
) {
  await scope.evaluate(
    (el, { startNeedle, endNeedle }) => {
      // The quote pill positions itself off the selection rect — keep the scope
      // inside the viewport or a fixed-position pill renders offscreen.
      el.scrollIntoView({ block: "center" });
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const nodes: Text[] = [];
      let node = walker.nextNode();
      while (node) {
        nodes.push(node as Text);
        node = walker.nextNode();
      }
      const find = (needle: string, fromEnd: boolean) => {
        const list = fromEnd ? [...nodes].reverse() : nodes;
        for (const text of list) {
          const idx = text.textContent?.indexOf(needle) ?? -1;
          if (idx >= 0) return { node: text, idx };
        }
        return null;
      };
      const start = find(startNeedle, false);
      const end = find(endNeedle, true);
      if (!start || !end) throw new Error(`selection needles not found: ${startNeedle}`);
      const range = document.createRange();
      range.setStart(start.node, start.idx);
      range.setEnd(end.node, end.idx + endNeedle.length);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    },
    { startNeedle, endNeedle },
  );
  const selected = await page.evaluate(() => window.getSelection()?.toString() ?? "");
  if (!selected.includes(startNeedle)) {
    throw new Error(`selection did not stick (got: "${selected.slice(0, 80)}")`);
  }
  if (options.release === false) return;
  const transcript = page.getByTestId("transcript");
  const box = await transcript.boundingBox();
  if (!box) throw new Error("transcript not laid out");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.up();
}

/**
 * Quoting opens the comment pill beside the selection and hands it the focus. Enter confirms the
 * typed comment; with none, Escape closes it and the quote stays as a card without one. Focus
 * goes back to the message box either way.
 */
async function settleCommentPill(page: Page, comment?: string) {
  const pill = page.getByTestId("quote-comment-pill");
  await expect(pill).toBeVisible();
  const field = pill.getByRole("textbox", { name: "Add an optional comment…" });
  await expect(field).toBeFocused();
  if (comment) {
    await field.fill(comment);
    await page.keyboard.press("Enter");
  } else {
    await page.keyboard.press("Escape");
  }
  await expect(pill).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: /Message/ })).toBeFocused();
}

/** Opens quotes resting as a stack into their row, where each card can be read and used. */
async function openQuoteStack(scope: Locator, count: number) {
  const toggle = scope.getByTestId("quote-stack-toggle");
  await expect(toggle).toHaveAccessibleName(`Show all ${count} quotes`);
  await expect(toggle).toHaveText(`See all ${count}`);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(toggle).toHaveAccessibleName("Fold quotes");
}

test("selecting a text span quotes it into a reply", async ({ page }, testInfo) => {
  const stamp = Date.now();
  await signup(page, `quote-${stamp}@rakazo.test`, "password12", "Quote Tester");
  await completeOnboarding(page);

  const transcript = page.getByTestId("transcript");
  const composer = page.getByRole("combobox", { name: /Message/ });
  const quoteButton = page.getByTestId("quote-selection");

  const sourceText = `quote-source-${stamp} shows **forty two percent** growth`;
  await composer.fill(sourceText);
  await composer.press("Enter");
  const sourceRow = transcript
    .locator("[data-message-id]")
    .filter({ has: page.getByTestId("message-user-bubble") })
    .filter({ hasText: `quote-source-${stamp}` })
    .first();
  const botRow = transcript
    .locator("[data-message-id]")
    .filter({ hasText: `done. i handled: quote-source-${stamp}` })
    .first();
  await expect(sourceRow).toBeVisible({ timeout: 20_000 });
  // The chat shows the send before the server stores it, and only the stored message can be quoted.
  await expectStoredSend(sourceRow);
  // Escape in the composer stops a working bot before it reaches the pill, so let the run finish.
  await expect(botRow).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);

  await selectAndRelease(page, sourceRow, "**forty two percent**");
  await expect(quoteButton).toBeVisible();
  await captureScreenshot(page, testInfo, "message-quote-selection");
  await page.keyboard.press("Escape");
  await expect(quoteButton).toHaveCount(0);

  // A selection with no mouse release (keyboard, assistive tech) still offers
  // Quote — the affordance hangs off selectionchange, not mouseup.
  await selectAndRelease(page, sourceRow, "**forty two percent**", "**forty two percent**", {
    release: false,
  });
  await expect(quoteButton).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(quoteButton).toHaveCount(0);

  // Quoting asks for an optional comment in a pill beside the selection and turns the excerpt
  // into a card at once. Escape keeps the quote with no comment and returns to the composer; the
  // card's arrival is announced through the composer live region.
  await selectAndRelease(page, sourceRow, "**forty two percent**");
  await expect(quoteButton).toBeVisible();
  await quoteButton.click();
  const cards = page.getByTestId("quote-card");
  const pill = page.getByTestId("quote-comment-pill");
  await expect(cards).toHaveCount(1);
  await expect(page.getByTestId("quote-cards-row")).toBeVisible();
  await expect(pill).toBeVisible();
  await expect(pill.getByRole("textbox")).toHaveAttribute(
    "placeholder",
    "Add an optional comment…",
  );
  await captureScreenshot(page, testInfo, "quote-comment-pill");
  await settleCommentPill(page);
  await expect(cards).toContainText("**forty two percent**");
  await expect(page.getByTestId("quote-card-comment")).toHaveCount(0);
  await expect(page.getByTestId("composer-announcement")).toHaveText(/Replying to/);

  // A new selection becomes a second card beside the first; the shortcut asks for its comment too.
  await sourceRow.click();
  await selectAndRelease(page, sourceRow, "growth");
  await expect(quoteButton).toBeVisible();
  await expect(quoteButton).toContainText(/⌘⇧L|Ctrl\+Shift\+L/);
  await captureScreenshot(page, testInfo, "quote-shortcut-pill");
  await page.keyboard.press("ControlOrMeta+Shift+L");
  await expect(quoteButton).toHaveCount(0);
  await settleCommentPill(page, "the growth figure");
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toContainText("**forty two percent**");
  await expect(cards.last()).toContainText("growth");
  await expect(cards.last().getByTestId("quote-card-comment")).toHaveText("the growth figure");
  await captureScreenshot(page, testInfo, "quote-shortcut-applied");

  // Each card has its own x; removing one keeps the other.
  await cards.last().getByTestId("quote-card-remove").click();
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("**forty two percent**");
  await expect(cards).not.toContainText("growth");
  await expect(composer).toBeFocused();
  await captureScreenshot(page, testInfo, "quote-stack-one-removed");

  // Escape drops the whole row, whatever its size: the first one closes the pill, the next the
  // reply. The shortcut is the transcript's, so focus leaves the composer first.
  await sourceRow.click();
  await selectAndRelease(page, sourceRow, "growth");
  await page.keyboard.press("ControlOrMeta+Shift+L");
  await expect(pill).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(pill).toHaveCount(0);
  await expect(cards).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(cards).toHaveCount(0);

  // A bot message quotes the same way as one of my own, and both ride on one reply.
  await botRow.click();
  await selectAndRelease(page, botRow, "forty two percent");
  await expect(quoteButton).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Shift+L");
  await settleCommentPill(page, "is this the headline?");
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("forty two percent");
  await expect(cards).not.toContainText("**forty two percent**");

  await sourceRow.click();
  await selectAndRelease(page, sourceRow, "**forty two percent**");
  await expect(quoteButton).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Shift+L");
  await settleCommentPill(page);
  await expect(cards).toHaveCount(2);
  await expect(cards.last()).toContainText("**forty two percent**");
  await expect(cards.last().getByTestId("quote-card-comment")).toHaveCount(0);

  // A card reopens its comment for editing, from the keyboard too.
  await cards
    .last()
    .getByRole("button", { name: /^Edit comment on quote/ })
    .focus();
  await page.keyboard.press("Enter");
  await expect(pill.getByRole("textbox")).toBeFocused();
  await pill.getByRole("textbox").fill("same figure, my own message");
  await pill.getByRole("button", { name: "Add comment" }).click();
  await expect(pill).toHaveCount(0);
  await expect(cards.last().getByTestId("quote-card-comment")).toHaveText(
    "same figure, my own message",
  );
  await expect(cards.first().getByTestId("quote-card-comment")).toHaveText("is this the headline?");
  await expect(composer).toBeFocused();
  await captureScreenshot(page, testInfo, "quote-cards-with-comments");

  const replyText = `quote-reply-${stamp} why this number?`;
  await composer.fill(replyText);
  await composer.press("Enter");
  await expect(cards).toHaveCount(0);
  // Sending disarms the reply — the live region must not keep a stale
  // "Replying to" that no longer describes anything after the chip is gone.
  await expect(page.getByTestId("composer-announcement")).toHaveText("");

  const replyRow = transcript
    .locator("[data-message-id]")
    .filter({ has: page.getByTestId("message-user-bubble") })
    .filter({ hasText: replyText })
    .first();
  await expect(replyRow).toBeVisible({ timeout: 20_000 });
  // Two quotes rest as a stack: the first card in front, the other peeking out behind it.
  const front = replyRow.getByTestId("quote-stack-front");
  await expect(front).toContainText("forty two percent");
  await expect(front).toContainText("is this the headline?");
  await expect(replyRow.getByTestId("reply-quote-cards")).toHaveCount(0);
  // Hovering fans the card behind out over the space kept for it, so nothing in the transcript moves.
  const back = replyRow.getByTestId("quote-stack-back");
  await expect(back).toHaveCount(1);
  const restingTransform = await back.evaluate((element) => getComputedStyle(element).transform);
  const scrollBefore = await transcript.evaluate((element) => element.scrollTop);
  const boxBefore = await replyRow.boundingBox();
  await front.hover();
  await expect
    .poll(() => back.evaluate((element) => getComputedStyle(element).transform))
    .not.toBe(restingTransform);
  expect(await transcript.evaluate((element) => element.scrollTop)).toBe(scrollBefore);
  expect(await replyRow.boundingBox()).toEqual(boxBefore);
  await captureScreenshot(page, testInfo, "message-quote-stack");
  // A click on the stack opens it, and jumps nowhere. The open row is a few pixels shorter than
  // the resting stack and the pinned transcript follows it; a jump would move a whole message.
  await front.click();
  await expect(replyRow.getByTestId("quote-stack-toggle")).toHaveAttribute("aria-expanded", "true");
  const scrollAfter = await transcript.evaluate((element) => element.scrollTop);
  expect(Math.abs(scrollAfter - scrollBefore)).toBeLessThanOrEqual(8);
  const parentPreview = replyRow.getByTestId("reply-parent-preview");
  await expect(parentPreview).toBeVisible();
  // The accessible name names the action AND the excerpt — the quote must not
  // be masked by a bare "Jump to original message" label.
  await expect(parentPreview).toHaveAccessibleName(/Jump to original message:.*forty two percent/);
  await expect(parentPreview).toContainText("forty two percent");
  await expect(parentPreview).not.toContainText("quote-source");
  // The second quote is the next card in the same row.
  const extraPreview = replyRow.getByTestId("reply-extra-preview");
  await expect(extraPreview).toHaveCount(1);
  await expect(extraPreview).toContainText("**forty two percent**");
  await expect(extraPreview).not.toContainText("quote-source");
  // Each quote carries its own comment beneath it.
  const comments = replyRow.getByTestId("reply-quote-comment");
  await expect(comments).toHaveText(["is this the headline?", "same figure, my own message"]);
  await captureScreenshot(page, testInfo, "message-quote-reply");

  await extraPreview.click();
  await expect(sourceRow).toBeInViewport();

  await page.reload();
  const reloadedRow = transcript
    .locator("[data-message-id]")
    .filter({ has: page.getByTestId("message-user-bubble") })
    .filter({ hasText: replyText })
    .first();
  await expect(reloadedRow).toBeVisible({ timeout: 20_000 });
  await openQuoteStack(reloadedRow, 2);
  await expect(reloadedRow.getByTestId("reply-parent-preview")).toContainText("forty two percent");
  await expect(reloadedRow.getByTestId("reply-extra-preview")).toContainText(
    "**forty two percent**",
  );
  await expect(reloadedRow.getByTestId("reply-quote-comment")).toHaveText([
    "is this the headline?",
    "same figure, my own message",
  ]);
});

test("an armed reply survives the parent paging out of the transcript", async ({ page }) => {
  const stamp = Date.now();
  await signup(page, `quote-evict-${stamp}@rakazo.test`, "password12", "Quote Tester");
  await completeOnboarding(page);

  const transcript = page.getByTestId("transcript");
  const composer = page.getByRole("combobox", { name: /Message/ });
  const botId = activeBotId(page);
  const userRow = (text: string) =>
    transcript
      .locator("[data-message-id]")
      .filter({ has: page.getByTestId("message-user-bubble") })
      .filter({ hasText: text })
      .first();

  const parentText = `quote-evict-parent-${stamp}`;
  await composer.fill(parentText);
  await composer.press("Enter");
  const parentRow = userRow(parentText);
  await expect(parentRow).toBeVisible({ timeout: 20_000 });
  await expectStoredSend(parentRow);

  await selectAndRelease(page, parentRow, `evict-parent-${stamp}`);
  await page.getByTestId("quote-selection").click();
  await settleCommentPill(page);
  const replyCard = page.getByTestId("quote-card");
  await expect(replyCard).toBeVisible();
  await expect(replyCard).toContainText(`evict-parent-${stamp}`);

  // Newer durable messages push the parent out of the latest page (window is
  // 100). While the flood's runs are alive, refreshes race the event stream and
  // get discarded as stale — so stop the thread to end the churn first.
  for (let i = 0; i < 105; i++) {
    await rpc(page, "threads/send", {
      botId,
      text: `quote-filler-${stamp}-${i}`,
      clientNonce: `qf-${stamp}-${i}`,
    });
  }
  const lastFiller = userRow(`quote-filler-${stamp}-104`);
  await expect(lastFiller).toBeVisible({ timeout: 30_000 });
  const lastFillerId = await lastFiller.getAttribute("data-message-id");
  expect(lastFillerId).toBeTruthy();
  await rpc(page, "threads/stop", { botId });
  // stop deletes the cancelled runs' thread.progress events; if one of those
  // was the last applied event, the live cursor outranks every later snapshot
  // and refreshes are discarded as stale. A reaction writes one durable event
  // past the wedge — no run, no new churn — so the next refresh can commit.
  await rpc(page, "threads/react", {
    botId,
    messageId: lastFillerId,
    reaction: "👍",
    clientNonce: `qr-${stamp}`,
  });
  // Opening the bot panel refreshes the thread.
  const panelButton = page.getByTestId("bot-settings-trigger");
  await expect(async () => {
    if ((await panelButton.getAttribute("aria-expanded")) === "true") {
      await panelButton.click();
    }
    await panelButton.click();
    await expect(parentRow).toHaveCount(0, { timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  await expect(replyCard).toBeVisible();

  const replyText = `quote-evict-reply-${stamp}`;
  await composer.fill(replyText);
  await composer.press("Enter");
  const replyRow = userRow(replyText);
  await expect(replyRow).toBeVisible({ timeout: 20_000 });
  const parentPreview = replyRow.getByTestId("reply-parent-preview");
  await expect(parentPreview).toBeVisible();
  await expect(parentPreview).toContainText(`evict-parent-${stamp}`);

  // The link still reaches the evicted parent via the around-page jump.
  await parentPreview.click();
  await expect(userRow(parentText)).toBeVisible({ timeout: 20_000 });

  // Stop the reply's run so its continues cannot churn into the next test.
  await rpc(page, "threads/stop", { botId });
});

test("triple-clicking the last paragraph of the latest reply quotes it", async ({ page }) => {
  const stamp = Date.now();
  await signup(page, `quote-triple-${stamp}@rakazo.test`, "password12", "Quote Tester");
  await completeOnboarding(page);

  const composer = page.getByRole("combobox", { name: /Message/ });
  await composer.fill(`quote-triple-${stamp}`);
  await composer.press("Enter");
  // The scripted bot answers in two paragraphs; the last one ends the transcript,
  // so a triple-click's selection runs on into the composer.
  const lastParagraph = page
    .getByTestId("message-bot-bubble")
    .locator("p")
    .filter({ hasText: `i handled: quote-triple-${stamp}` });
  await expect(lastParagraph).toBeVisible({ timeout: 20_000 });

  await lastParagraph.click({ clickCount: 3 });
  const quoteButton = page.getByTestId("quote-selection");
  await expect(quoteButton).toBeVisible();
  await quoteButton.click();
  await settleCommentPill(page);
  await expect(page.getByTestId("quote-card")).toContainText(`i handled: quote-triple-${stamp}`);
});

test("quoting a second message adds a card beside the armed reply", async ({ page }) => {
  const stamp = Date.now();
  await signup(page, `quote-switch-${stamp}@rakazo.test`, "password12", "Quote Tester");
  await completeOnboarding(page);

  const transcript = page.getByTestId("transcript");
  const composer = page.getByRole("combobox", { name: /Message/ });
  const quoteButton = page.getByTestId("quote-selection");
  const cards = page.getByTestId("quote-card");
  const userRow = (text: string) =>
    transcript
      .locator("[data-message-id]")
      .filter({ has: page.getByTestId("message-user-bubble") })
      .filter({ hasText: text })
      .first();

  const firstText = `quote-switch-a-${stamp}`;
  const secondText = `quote-switch-b-${stamp}`;
  // Each send must resolve before the next Enter — the composer swallows
  // input while a send is in flight.
  const sentFirst = page.waitForResponse(
    (response) => response.url().includes("/rpc/threads/send") && response.ok(),
  );
  await composer.fill(firstText);
  await composer.press("Enter");
  await sentFirst;
  const firstRow = userRow(firstText);
  await expect(firstRow).toBeVisible({ timeout: 20_000 });
  const sentSecond = page.waitForResponse(
    (response) => response.url().includes("/rpc/threads/send") && response.ok(),
  );
  await composer.fill(secondText);
  await composer.press("Enter");
  await sentSecond;
  const secondRow = userRow(secondText);
  await expect(secondRow).toBeVisible({ timeout: 20_000 });

  // Arm a quote on the first message…
  await selectAndRelease(page, firstRow, firstText);
  await quoteButton.click();
  await settleCommentPill(page);
  await expect(cards).toContainText("switch-a");

  // …then quote the second: it becomes a card beside the first, and focus returns to
  // the composer instead of dropping to <body>.
  await secondRow.scrollIntoViewIfNeeded();
  await selectAndRelease(page, secondRow, secondText);
  await quoteButton.click();
  await settleCommentPill(page);
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toContainText("switch-a");
  await expect(cards.last()).toContainText("switch-b");

  // Removing the first quote promotes the second to the lead of the reply.
  await cards.first().getByTestId("quote-card-remove").click();
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("switch-b");
  await expect(composer).toBeFocused();

  // Removing the last card cancels the reply and announces it in the same event that disarms
  // it — the send-disarm clear must not wipe it.
  await cards.first().getByTestId("quote-card-remove").click();
  await expect(cards).toHaveCount(0);
  await expect(composer).toBeFocused();
  await expect(page.getByTestId("composer-announcement")).toHaveText(/Reply cancelled/);
});

test("a row of quote cards has no limit, survives a failed send and keeps a pick made in flight", async ({
  page,
}, testInfo) => {
  const stamp = Date.now();
  await signup(page, `quote-stack-${stamp}@rakazo.test`, "password12", "Quote Tester");
  await completeOnboarding(page);

  const transcript = page.getByTestId("transcript");
  const composer = page.getByRole("combobox", { name: /Message/ });
  const quoteButton = page.getByTestId("quote-selection");
  const cards = page.getByTestId("quote-card");
  const userRow = (text: string) =>
    transcript
      .locator("[data-message-id]")
      .filter({ has: page.getByTestId("message-user-bubble") })
      .filter({ hasText: text })
      .first();

  const words = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf"];
  const sourceText = `quote-stack-${stamp} ${words.join(" ")}`;
  const sentSource = page.waitForResponse(
    (response) => response.url().includes("/rpc/threads/send") && response.ok(),
  );
  await composer.fill(sourceText);
  await composer.press("Enter");
  await sentSource;
  const sourceRow = userRow(`quote-stack-${stamp}`);
  await expect(sourceRow).toBeVisible({ timeout: 20_000 });
  const quote = async (word: string, comment?: string) => {
    await selectAndRelease(page, sourceRow, word);
    await expect(quoteButton).toBeVisible();
    await quoteButton.click();
    await expect(quoteButton).toHaveCount(0);
    await settleCommentPill(page, comment);
  };

  await quote("golf");
  await quote("alpha");
  await quote("bravo", "why bravo");
  // The same excerpt twice is one quote: it is not taken, so no pill asks about it.
  await selectAndRelease(page, sourceRow, "alpha");
  await quoteButton.click();
  await expect(page.getByTestId("quote-comment-pill")).toHaveCount(0);
  await expect(cards).toHaveCount(3);
  await quote("charlie");
  await quote("delta");
  // From the fifth on, the quotes rest as a stack that says how many it holds.
  await expect(cards).toHaveCount(0);
  const stackFront = page.getByTestId("quote-stack-front");
  await expect(stackFront).toContainText("golf");
  await expect(page.getByTestId("quote-stack-toggle")).toHaveText("See all 5");
  // The front card has its own x, so a quote can be dropped without opening the stack.
  const frontRemove = stackFront.getByTestId("quote-stack-remove");
  await expect(frontRemove).toHaveAccessibleName("Remove quote: golf");
  const removeBox = (await frontRemove.boundingBox())!;
  const frontBox = (await stackFront.boundingBox())!;
  expect(removeBox.width).toBeGreaterThanOrEqual(24);
  expect(removeBox.height).toBeGreaterThanOrEqual(24);
  expect(removeBox.x).toBeGreaterThanOrEqual(frontBox.x);
  expect(removeBox.x + removeBox.width).toBeLessThanOrEqual(frontBox.x + frontBox.width);
  expect(removeBox.y).toBeGreaterThanOrEqual(frontBox.y);
  await frontRemove.focus();
  await page.keyboard.press("Enter");
  // Four left fit the row again, and the focus moves to the x of its first card.
  await expect(cards).toHaveCount(4);
  await expect(cards.first()).toContainText("alpha");
  await expect(cards.first().getByTestId("quote-card-remove")).toBeFocused();
  // A new quote never opens the stack.
  await quote("echo");
  await expect(cards).toHaveCount(0);
  await expect(stackFront).toContainText("alpha");
  await quote("foxtrot");
  await captureScreenshot(page, testInfo, "quote-stack-resting");
  // There is no limit: the sixth quote is taken like the others, and nothing says otherwise.
  await openQuoteStack(page.locator("body"), 6);
  await expect(cards).toHaveCount(6);
  await expect(page.getByTestId("reply-stack-limit")).toHaveCount(0);
  await expect(page.getByText(/quotes per reply/)).toHaveCount(0);
  // One row, scrolling sideways past the four whole cards in front, rather than a stack of strips.
  const row = page.getByTestId("quote-cards-row");
  await expect(row).toHaveCSS("overflow-x", "auto");
  await expect(row).toHaveCSS("flex-wrap", "nowrap");
  expect(await row.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  expect(
    await row.evaluate((element) => {
      const edge = element.getBoundingClientRect();
      return [...element.children].filter((card) => {
        const box = card.getBoundingClientRect();
        return box.left >= edge.left - 0.5 && box.right <= edge.right + 0.5;
      }).length;
    }),
  ).toBe(4);
  await captureScreenshot(page, testInfo, "quote-stack-many");

  // A failed send keeps the words, every quote and its comment.
  const replyText = `quote-stack-reply-${stamp}`;
  await page.route("**/rpc/threads/send", (route) => route.abort("internetdisconnected"));
  await composer.fill(replyText);
  await composer.press("Enter");
  await expect(composer).toHaveValue(replyText);
  await expect(cards).toHaveCount(6);
  await expect(page.getByTestId("quote-card-comment")).toHaveText("why bravo");
  await captureScreenshot(page, testInfo, "quote-stack-send-failed");
  await page.unroute("**/rpc/threads/send");

  // The retry carries the stack; a quote picked while it is on its way stays for the next message.
  await cards.filter({ hasText: "echo" }).getByTestId("quote-card-remove").click();
  await expect(cards).toHaveCount(5);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/rpc/threads/send", async (route) => {
    await held;
    await route.continue();
  });
  const sentReply = page.waitForResponse(
    (response) => response.url().includes("/rpc/threads/send") && response.ok(),
  );
  await composer.press("Enter");
  await expect(composer).toHaveValue("");
  await quote("golf");
  await expect(cards).toHaveCount(6);
  release();
  await sentReply;
  await page.unroute("**/rpc/threads/send");
  // Comments leave with the send; the pick made in flight stays, without one.
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("golf");
  await expect(page.getByTestId("quote-card-comment")).toHaveCount(0);
  await captureScreenshot(page, testInfo, "quote-picked-in-flight");

  const replyRow = userRow(replyText);
  await expect(replyRow).toBeVisible({ timeout: 20_000 });
  await openQuoteStack(replyRow, 5);
  await expect(replyRow.getByTestId("reply-parent-preview")).toContainText("alpha");
  const extraPreviews = replyRow.getByTestId("reply-extra-preview");
  await expect(extraPreviews).toContainText(["bravo", "charlie", "delta", "foxtrot"]);
  await expect(replyRow.getByTestId("quote-card-label")).toHaveText(Array(5).fill("You"));
  await expect(replyRow.getByTestId("reply-quote-comment")).toHaveText("why bravo");
  // The sent quotes are cards in one row that scrolls sideways when they do not fit.
  await expect(replyRow.getByTestId("reply-quote-cards")).toHaveCSS("overflow-x", "auto");
  await replyRow.scrollIntoViewIfNeeded();
  await captureScreenshot(page, testInfo, "quote-stack-transcript");

  // A reply whose first quoted message is gone still shows the quotes after it. Deleting a
  // message has no control in the app, so the thread reads are rewritten the way the server
  // sends a reply after its parent row is removed: no parent id, a null preview, the quote kept.
  const dropFirstTarget = async (route: Route) => {
    const response = await route.fetch();
    const body = await response.json();
    // A thread arrives in the app's first read, a thread read or a page of older messages.
    for (const message of body.json?.thread?.messages ?? body.json?.messages ?? []) {
      if (!message.extraReplyQuotes?.length) continue;
      delete message.replyToMessageId;
      message.replyPreview = null;
    }
    await route.fulfill({ response, json: body });
  };
  const threadReads = /\/rpc\/(bootstrap|threads\/get|threads\/messages)$/;
  await page.route(threadReads, dropFirstTarget);
  await page.reload();
  const reloadedRow = userRow(replyText);
  await expect(reloadedRow).toBeVisible({ timeout: 20_000 });
  await openQuoteStack(reloadedRow, 5);
  await expect(reloadedRow.getByTestId("reply-parent-preview")).toHaveText(
    "Original message unavailable",
  );
  await expect(reloadedRow.getByTestId("reply-extra-preview")).toHaveCount(4);
  // The comment on a surviving quote is not lost with the first source.
  await expect(reloadedRow.getByTestId("reply-quote-comment")).toHaveText("why bravo");
  await reloadedRow.scrollIntoViewIfNeeded();
  await captureScreenshot(page, testInfo, "quote-stack-first-target-deleted");
  await page.unroute(threadReads);
});

test("a reply can be only quote cards, and a click away keeps a quote without a comment", async ({
  page,
}, testInfo) => {
  const stamp = Date.now();
  await signup(page, `quote-cards-${stamp}@rakazo.test`, "password12", "Quote Tester");
  await completeOnboarding(page);

  const transcript = page.getByTestId("transcript");
  const composer = page.getByRole("combobox", { name: /Message/ });
  const quoteButton = page.getByTestId("quote-selection");
  const pill = page.getByTestId("quote-comment-pill");
  const cards = page.getByTestId("quote-card");
  const send = page.getByRole("button", { name: "Send", exact: true });

  const sentSource = page.waitForResponse(
    (response) => response.url().includes("/rpc/threads/send") && response.ok(),
  );
  await composer.fill(`quote-cards-${stamp} lorem ipsum dolor sit amet`);
  await composer.press("Enter");
  await sentSource;
  const sourceRow = transcript
    .locator("[data-message-id]")
    .filter({ has: page.getByTestId("message-user-bubble") })
    .filter({ hasText: `quote-cards-${stamp}` })
    .first();
  await expect(sourceRow).toBeVisible({ timeout: 20_000 });
  await expectStoredSend(sourceRow);
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);

  // With no quote and no words there is nothing to send.
  await expect(send).toBeDisabled();

  // Clicking away closes the pill and keeps the quote with no comment.
  await selectAndRelease(page, sourceRow, "lorem");
  await quoteButton.click();
  await expect(pill).toBeVisible();
  await page.getByTestId("transcript").click({ position: { x: 4, y: 40 } });
  await expect(pill).toHaveCount(0);
  await expect(cards).toHaveCount(1);
  await expect(page.getByTestId("quote-card-comment")).toHaveCount(0);

  // The arrow confirms the comment.
  await selectAndRelease(page, sourceRow, "ipsum");
  await quoteButton.click();
  await pill.getByRole("textbox").fill("check this word");
  await pill.getByRole("button", { name: "Add comment" }).click();
  await expect(pill).toHaveCount(0);
  await expect(cards).toHaveCount(2);
  await expect(cards.last().getByTestId("quote-card-comment")).toHaveText("check this word");

  // Cards are enough to send: no words typed.
  await expect(composer).toHaveValue("");
  await expect(send).toBeEnabled();
  await captureScreenshot(page, testInfo, "quote-cards-only");
  await send.click();
  await expect(cards).toHaveCount(0);

  const replyFront = transcript
    .getByTestId("quote-stack-front")
    .filter({ hasText: "lorem" })
    .first();
  await expect(replyFront).toBeVisible({ timeout: 20_000 });
  // Held by its id: the front card that finds the row is gone once the stack opens.
  const replyId = await transcript
    .locator("[data-message-id]")
    .filter({ has: page.getByTestId("quote-stack-front").filter({ hasText: "lorem" }) })
    .first()
    .getAttribute("data-message-id");
  const replyRow = transcript.locator(`[data-message-id="${replyId}"]`);
  await openQuoteStack(replyRow, 2);
  await expect(replyRow.getByTestId("reply-parent-preview")).toContainText("lorem");
  await expect(replyRow.getByTestId("reply-extra-preview")).toContainText("ipsum");
  await expect(replyRow.getByTestId("reply-quote-comment")).toHaveText("check this word");
  await captureScreenshot(page, testInfo, "quote-cards-only-transcript");
});

test("clicking a quote in a sent reply jumps to the original message and lights the quoted words", async ({
  page,
}, testInfo) => {
  const stamp = Date.now();
  await signup(page, `quote-jump-${stamp}@rakazo.test`, "password12", "Quote Tester");
  await completeOnboarding(page);

  const transcript = page.getByTestId("transcript");
  const composer = page.getByRole("combobox", { name: /Message/ });
  const quoteButton = page.getByTestId("quote-selection");
  const userRow = (text: string) =>
    transcript
      .locator("[data-message-id]")
      .filter({ has: page.getByTestId("message-user-bubble") })
      .filter({ hasText: text })
      .first();

  await composer.fill(`quote-jump-source-${stamp} the launch moves to friday`);
  await composer.press("Enter");
  const sourceRow = userRow(`quote-jump-source-${stamp}`);
  await expect(sourceRow).toBeVisible({ timeout: 20_000 });
  await expectStoredSend(sourceRow);
  // Escape in the composer stops a working bot before it reaches the pill, so let the run finish.
  await expect(
    transcript
      .locator("[data-message-id]")
      .filter({ hasText: `done. i handled: quote-jump-source-${stamp}` }),
  ).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);

  // A drag over the transcript moves focus off the composer, where the shortcut stays the editor's.
  await sourceRow.click();
  await selectAndRelease(page, sourceRow, "moves to friday");
  await expect(quoteButton).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Shift+L");
  await settleCommentPill(page, "when exactly?");
  const replyText = `quote-jump-reply-${stamp} which friday?`;
  await composer.fill(replyText);
  await composer.press("Enter");
  const replyRow = userRow(replyText);
  await expect(replyRow).toBeVisible({ timeout: 20_000 });

  const quoteLine = replyRow.getByTestId("quote-jump");
  await expect(quoteLine).toContainText("moves to friday");
  const jumpButton = replyRow.getByRole("button", {
    name: /^Jump to original message:.*moves to friday/,
  });
  await expect(jumpButton).toHaveCSS("cursor", "pointer");
  // The row itself is never flashed for a quote of a passage: it is only read, to prove that.
  const rowFlashes = () => sourceRow.evaluate((row) => row.getAnimations().length);
  // The passage is a Custom Highlight, so what is lit is the text of its range, not an element.
  const passage = () =>
    page.evaluate(() => {
      const highlight = CSS.highlights.get("rk-quote-jump");
      return highlight ? [...highlight].map((range) => range.toString()) : null;
    });
  // The highlight cannot be animated itself; its strength is animated on the message body.
  const body = sourceRow.locator("[data-quote-message-id]");
  const fadeStrengths = () =>
    body.evaluate((element) => [
      ...new Set(
        element
          .getAnimations()
          .flatMap((animation) =>
            (animation.effect as KeyframeEffect)
              .getKeyframes()
              .map((frame) => String(frame["--rk-quote-flash"])),
          ),
      ),
    ]);
  const passageEnded = () => expect.poll(passage, { timeout: 10_000 }).toBeNull();

  // A click lands on the source row and lights only the quoted words, with nothing marked in it.
  await quoteLine.click();
  await expect(sourceRow).toBeInViewport();
  await expect.poll(passage).toEqual(["moves to friday"]);
  expect(await rowFlashes()).toBe(0);
  expect((await fadeStrengths()).length).toBeGreaterThan(1);
  await expect(sourceRow.locator("[data-quote-jump]")).toHaveCount(1);
  await expect(sourceRow.locator("mark")).toHaveCount(0);
  await captureScreenshot(page, testInfo, "quote-jump-passage");
  await passageEnded();
  await expect(sourceRow.locator("[data-quote-jump]")).toHaveCount(0);
  expect(await rowFlashes()).toBe(0);

  // The line is a button: Enter and Space reach it from the keyboard and jump the same way.
  for (const key of ["Enter", "Space"]) {
    await jumpButton.focus();
    await page.keyboard.press(key);
    await expect.poll(passage).toEqual(["moves to friday"]);
    await passageEnded();
  }

  // With reduced motion the passage is held lit, with no fade.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await quoteLine.click();
  await expect.poll(passage).toEqual(["moves to friday"]);
  expect(await fadeStrengths()).toEqual([]);
  expect(await rowFlashes()).toBe(0);
});
