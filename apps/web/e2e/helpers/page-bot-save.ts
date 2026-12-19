import type { Page } from "@playwright/test";
import { rpc } from "./helpers";

/** The bot saves edits to a page, through the scripted bot's direct `save_page` command. */
export async function saveAsBot(
  page: Page,
  botId: string,
  pageId: string,
  edits: { find: string; replace: string }[],
) {
  await rpc(page, "threads/send", {
    botId,
    text: `call save_page with ${JSON.stringify({ pageId, edits })}\nthen say Done.`,
    clientNonce: `bot-save-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  });
}
