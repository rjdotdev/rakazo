import type { MessageBlock, ToolHistory } from "@rakazo/contracts";
import { ToolHistorySchema, truncateReplyQuote } from "@rakazo/contracts";
import type { AgentHistorySegment } from "@rakazo/core";
import {
  blocksToAgentHistorySegments,
  blocksToAgentHistoryText,
  messageReaction,
  normalizeQuoteComment,
  quoteCommentsOf,
  withoutQuoteComments,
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
  /**
   * The comment on the first quote, for a message whose sealed blocks were already opened and
   * their comments lifted out (as the history read does). A message still holding its blocks'
   * comment carrier is read from the carrier instead.
   */
  replyQuoteComment?: string | null;
  /** Likewise, a further quote's `comment` is the one lifted from the sealed blocks. */
  extraReplyQuotes?: unknown;
  replyTo?: QuotedMessage | null;
};

/**
 * What a reply's quotes were commented, in the person's words. They live in the sealed blocks
 * (on the text block that carries them) and nowhere in the plaintext quote columns; a reader that
 * already opened the blocks hands them over beside their quotes instead. Trimmed and capped,
 * nothing when blank.
 */
function quoteCommentsFor(message: ReplyMessage): {
  first: string | undefined;
  extras: Array<string | undefined>;
} {
  const sealed = quoteCommentsOf(message.blocks);
  const lifted = Array.isArray(message.extraReplyQuotes) ? message.extraReplyQuotes : [];
  return {
    first: sealed.first ?? normalizeQuoteComment(message.replyQuoteComment),
    extras: lifted.map(
      (quote: unknown, index) =>
        sealed.extras[index] ??
        normalizeQuoteComment((quote as { comment?: unknown } | null)?.comment),
    ),
  };
}

/** A quote's comment rides inside the escaped JSON note as data. Nothing when there is none. */
function commentField(comment: string | undefined): { comment?: string } {
  return comment ? { comment } : {};
}

/** The blocks as the model reads them: the carrier of quote comments is not what was said. */
function messageBlocks(message: QuotedMessage): MessageBlock[] {
  return withoutQuoteComments(storedMessageBlocks(message));
}

function replyContext(source: ReplyMessage, threadId: string): string | undefined {
  const target = source.replyTo;
  // A target in another thread is never read, nor is anything quoted from it. A target that is
  // gone (deleted) leaves the quotes the person kept: they are text stored on the reply itself.
  if (target && target.threadId !== threadId) return undefined;
  const emoji = messageReaction({ ...source, blocks: messageBlocks(source) });
  // A selected-text excerpt narrows the reply to just that span; reactions stay
  // on the whole-message path because a reaction always targets the message.
  // A page card is always read whole, so the bot gets the page's id, not just its title.
  const wholePage = target ? isPageCardMessage(messageBlocks(target)) : false;
  const excerpt =
    !emoji && !wholePage && typeof source.replyQuote === "string"
      ? source.replyQuote.trim()
      : undefined;
  // Without its target there is no message to read whole, nor a reaction to place: only quotes.
  if (!target && !excerpt) return undefined;
  const comments = quoteCommentsFor(source);
  const alsoQuoted = excerpt
    ? storedExtraReplyQuotes(source).map((extra, index) => ({
        messageId: extra.messageId,
        role: extra.role,
        botId: extra.botId,
        quotedText: truncateReplyQuote(extra.text.trim()),
        ...commentField(comments.extras[index]),
      }))
    : [];
  const targetPayload = excerpt
    ? {
        quotedText: truncateReplyQuote(excerpt),
        ...commentField(comments.first),
        ...(alsoQuoted.length ? { alsoQuoted } : {}),
      }
    : (() => {
        const content = target ? blocksToAgentHistoryText(messageBlocks(target)) : "";
        return {
          content: content.slice(0, 20_000),
          ...(content.length > 20_000 ? { truncated: true } : {}),
        };
      })();
  const quote = JSON.stringify({
    // Nothing is made up for a deleted target: no id, role or bot.
    messageId: target?.id,
    role: target?.role,
    botId: target?.botId ?? undefined,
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

/**
 * The row as stored: its quote columns are plaintext and never hold a comment, so one found there
 * (written by another release) is not read; the sealed blocks are the only place comments come from.
 */
function withoutPlaintextComments<M extends { extraReplyQuotes?: unknown }>(row: M): M {
  if (!Array.isArray(row.extraReplyQuotes)) return row;
  return {
    ...row,
    extraReplyQuotes: row.extraReplyQuotes.map((quote: unknown) => {
      if (!quote || typeof quote !== "object" || !("comment" in quote)) return quote;
      const { comment: _comment, ...rest } = quote as Record<string, unknown>;
      return rest;
    }),
  };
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
      extraReplyQuotes: true,
      replyTo: { select: selection },
    },
  });
  return source ? replyContext(withoutPlaintextComments(source), threadId) : undefined;
}
