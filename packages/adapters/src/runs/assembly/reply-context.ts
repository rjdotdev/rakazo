import type { MessageBlock, ToolHistory } from "@rakazo/contracts";
import {
  REPLY_QUOTE_COMMENT_MAX_LENGTH,
  ToolHistorySchema,
  truncateReplyQuote,
} from "@rakazo/contracts";
import type { AgentHistorySegment } from "@rakazo/core";
import {
  blocksToAgentHistorySegments,
  blocksToAgentHistoryText,
  messageReaction,
  withToolHistory,
} from "@rakazo/core";
import { isPageCardMessage } from "@rakazo/core/message-quote";
import type { PrismaClient } from "@rakazo/db";
import { storedExtraReplyQuotes, storedMessageBlocks } from "@rakazo/db";
import { replyTargetNote } from "../../runtime/context/history-replay.prompt.js";

type QuotedMessage = {
  id: string;
  threadId: string;
  role: string;
  botId?: string | null;
  blocks: unknown;
};
type ReplyMessage = QuotedMessage & {
  replyToMessageId?: string | null;
  replyQuote?: string | null;
  replyQuoteComment?: string | null;
  extraReplyQuotes?: unknown;
  replyTo?: QuotedMessage | null;
};

/**
 * A quote's comment is the sender's own words about it, so like the quote it is capped and rides
 * inside the escaped JSON note as data. Nothing when there is none.
 */
function quoteComment(comment: string | null | undefined): { comment?: string } {
  const text = typeof comment === "string" ? comment.trim() : "";
  if (!text) return {};
  const capped = text.slice(0, REPLY_QUOTE_COMMENT_MAX_LENGTH);
  const last = capped.charCodeAt(capped.length - 1);
  return { comment: last >= 0xd800 && last <= 0xdbff ? capped.slice(0, -1) : capped };
}

function messageBlocks(message: QuotedMessage): MessageBlock[] {
  return storedMessageBlocks(message);
}

function replyContext(source: ReplyMessage, threadId: string): string | undefined {
  const target = source.replyTo;
  if (!target || target.threadId !== threadId) return undefined;
  const emoji = messageReaction({ ...source, blocks: messageBlocks(source) });
  // A selected-text excerpt narrows the reply to just that span; reactions stay
  // on the whole-message path because a reaction always targets the message.
  // A page card is always read whole, so the bot gets the page's id, not just its title.
  const wholePage = isPageCardMessage(messageBlocks(target));
  const excerpt =
    !emoji && !wholePage && typeof source.replyQuote === "string"
      ? source.replyQuote.trim()
      : undefined;
  const alsoQuoted = excerpt
    ? storedExtraReplyQuotes(source).map((extra) => ({
        messageId: extra.messageId,
        role: extra.role,
        botId: extra.botId,
        quotedText: truncateReplyQuote(extra.text.trim()),
        ...quoteComment(extra.comment),
      }))
    : [];
  const targetPayload = excerpt
    ? {
        quotedText: truncateReplyQuote(excerpt),
        ...quoteComment(source.replyQuoteComment),
        ...(alsoQuoted.length ? { alsoQuoted } : {}),
      }
    : (() => {
        const content = blocksToAgentHistoryText(messageBlocks(target));
        return {
          content: content.slice(0, 20_000),
          ...(content.length > 20_000 ? { truncated: true } : {}),
        };
      })();
  const quote = JSON.stringify({
    messageId: target.id,
    role: target.role,
    botId: target.botId ?? undefined,
    ...targetPayload,
  })
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e");
  return replyTargetNote(emoji, quote);
}

export function messageToAgentHistoryText(message: ReplyMessage): string {
  return [replyContext(message, message.threadId), blocksToAgentHistoryText(messageBlocks(message))]
    .filter(Boolean)
    .join("\n\n");
}

/** A message split at its tool steps, as messageToAgentHistoryText reads it; none without steps. */
export function messageToAgentHistorySegments(
  message: ReplyMessage & { toolHistory?: string | null },
): AgentHistorySegment[] | undefined {
  const segments = blocksToAgentHistorySegments(
    withToolHistory(messageBlocks(message), parsedToolHistory(message.toolHistory)),
  );
  if (!segments.some((segment) => "steps" in segment)) return undefined;
  const context = replyContext(message, message.threadId);
  return context ? [{ text: context }, ...segments] : segments;
}

/** The runtime's record of the turn a reply ended, when it kept one. */
export function messageTranscript(message: { toolHistory?: string | null }): string | undefined {
  return parsedToolHistory(message.toolHistory)?.transcript;
}

/** A message's stored tool history, or none when it has none or it cannot be read. */
function parsedToolHistory(stored: string | null | undefined): ToolHistory | undefined {
  if (!stored) return undefined;
  try {
    const parsed = ToolHistorySchema.safeParse(JSON.parse(stored));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Fetch the explicit target even when it has fallen outside the history window. */
export async function loadReplyContext(
  prisma: PrismaClient,
  threadId: string,
  sourceMessageId: string | null | undefined,
): Promise<string | undefined> {
  if (!sourceMessageId) return undefined;
  const selection = { id: true, threadId: true, role: true, botId: true, blocks: true } as const;
  const source = await prisma.message.findFirst({
    where: { id: sourceMessageId, threadId },
    select: {
      ...selection,
      replyToMessageId: true,
      replyQuote: true,
      replyQuoteComment: true,
      extraReplyQuotes: true,
      replyTo: { select: selection },
    },
  });
  return source ? replyContext(source, threadId) : undefined;
}
