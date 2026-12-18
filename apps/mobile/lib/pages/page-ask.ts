import type { AiDataUse, PageCommentDraft, PageDetail, PageEditEvent } from "@rakazo/contracts";
import { ensureAiDataConsent, newClientId } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import { allowPromptedAiConsent, rpc } from "../api/api";
import { askPage, sendPageComments } from "../api/api-live";
import { promptAiConsent } from "../settings/ai-consent";

const ASK_USES: AiDataUse[] = ["model", "memory"];

type PageChat = Pick<PageDetail, "id" | "botId" | "groupId">;

const chatOf = (page: PageChat) =>
  page.groupId ? { groupId: page.groupId } : page.botId ? { botId: page.botId } : null;

/** A message to the page's bot shares the chat with its model, so that is confirmed first. */
async function ensureConsent(chat: NonNullable<ReturnType<typeof chatOf>>, signal: AbortSignal) {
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
  const chat = chatOf(page);
  if (!chat || signal.aborted) return null;
  const answer = await bestEffort(
    "page ask",
    (async () => {
      await ensureConsent(chat, signal);
      if (signal.aborted) return null;
      return askPage(page.id, text, signal);
    })(),
  );
  return answer ?? null;
}

/**
 * The owner's queued comments, sent to the page's bot as one request; each event of its turn goes
 * to `emit`. Like a question, the comments are a message in the chat, so consent comes first.
 */
export async function sendCommentsToBot(
  page: PageChat,
  comments: PageCommentDraft[],
  expectedVersion: number,
  signal: AbortSignal,
  emit: (event: PageEditEvent) => void,
): Promise<void> {
  const chat = chatOf(page);
  if (!chat) throw new Error("This page has no chat to send comments to.");
  await ensureConsent(chat, signal);
  await sendPageComments(
    { pageId: page.id, expectedVersion, comments, clientNonce: newClientId() },
    emit,
    signal,
  );
}
