import type { AiDataUse, PageDetail } from "@rakazo/contracts";
import { ensureAiDataConsent } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import { allowPromptedAiConsent, rpc } from "../api/api";
import { askPage } from "../api/api-live";
import { promptAiConsent } from "../settings/ai-consent";

const ASK_USES: AiDataUse[] = ["model", "memory"];

type PageChat = Pick<PageDetail, "id" | "botId" | "groupId">;

/** A message to the page's bot shares the chat with its model, so that is confirmed first. */
export async function ensurePageAiConsent(page: PageChat, signal: AbortSignal) {
  const chat = page.groupId ? { groupId: page.groupId } : page.botId ? { botId: page.botId } : null;
  if (!chat) throw new Error("This page has no chat.");
  await ensureAiDataConsent({
    uses: ASK_USES,
    status: () => rpc("aiConsent/status", { ...chat, uses: ASK_USES }, { signal }),
    prompt: (recipient) => {
      signal.throwIfAborted();
      return promptAiConsent(recipient);
    },
    allow: (input) => allowPromptedAiConsent(input),
  });
}

/**
 * A page's question to its bot, answered with the text of the bot's reply; null when there is
 * none. The question is a message in the chat, so its AI data sharing is confirmed first.
 */
export async function askPageBot(
  page: PageChat,
  text: string,
  signal: AbortSignal,
): Promise<string | null> {
  if (signal.aborted) return null;
  const answer = await bestEffort(
    "page ask",
    (async () => {
      await ensurePageAiConsent(page, signal);
      if (signal.aborted) return null;
      return askPage(page.id, text, signal);
    })(),
  );
  return answer ?? null;
}
