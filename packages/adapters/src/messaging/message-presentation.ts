import type { MessagingPlatformDescriptor, MessagingSendRequest } from "@rakazo/adapter-kit";
import { parseBotAvatarValue } from "@rakazo/contracts";
import { botMessageContext } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { storedMessageBlocks } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import type { Root } from "chat";
import { parseMarkdown, root, stringifyMarkdown } from "chat";
import { inlineReferences } from "./markdown-split.js";
import { splitOutboundBody } from "./messaging-platforms.js";

type Presentation = Partial<Pick<MessagingSendRequest, "body" | "sender" | "quote">>;

/**
 * How an outgoing message shows who wrote it and whom it quotes.
 *
 * The sender is the author of the message it carries, or for a notice about a person's message,
 * the bot answering that conversation. One that carries no message, such as a linking
 * confirmation, is Rakazo's own, and a group post already opens with whose bot wrote it.
 *
 * Neither has a picture: a bot's avatar is served only to signed-in members of its Space.
 */
export async function messagePresentation(
  prisma: Pick<PrismaClient, "message" | "bot" | "run">,
  { body, kind, sourceMessageId }: { body: string; kind: string; sourceMessageId: string | null },
  platform: Pick<MessagingPlatformDescriptor, "capabilities" | "outbound"> | undefined,
): Promise<Presentation> {
  if (kind === "group" || !sourceMessageId || !platform?.capabilities.senderIdentity) return {};
  const source = await prisma.message.findUnique({
    where: { id: sourceMessageId },
    select: {
      botId: true,
      runId: true,
      thread: { select: { externalConversation: { select: { botId: true } } } },
    },
  });
  const botId = source?.botId ?? source?.thread.externalConversation?.botId;
  if (!botId) return {};
  const bot = await prisma.bot.findUnique({ where: { id: botId }, select: { name: true } });
  return {
    ...(bot ? { sender: { name: bot.name } } : {}),
    ...(platform.capabilities.quoteCards && source?.runId
      ? // Left as written when it cannot be read.
        await bestEffort("quote card", relayedQuote(prisma, body, source.runId, platform.outbound))
      : {}),
  };
}

/**
 * The bot message that woke a run, taken off the end of the reply that quotes it. Only words that
 * bot wrote count, so no quote is credited to a bot that did not say it.
 */
async function relayedQuote(
  prisma: Pick<PrismaClient, "bot" | "run">,
  body: string,
  runId: string,
  outbound: MessagingPlatformDescriptor["outbound"],
): Promise<Presentation> {
  // Each side is sent alone, so its links cannot rely on definitions left in the other.
  const parse = (markdown: string) =>
    inlineReferences(parseMarkdown(markdown) as Parameters<typeof inlineReferences>[0]) as Root;
  const intro = parse(body).children;
  const last = intro.pop();
  const reply = intro
    .map(({ position }, index) =>
      position
        ? body.slice(position.start.offset, position.end.offset)
        : stringifyMarkdown(root([intro[index]!])).trimEnd(),
    )
    .join("\n\n");
  // Links written inline can outgrow one message, and a card needs words to go under.
  if (last?.type !== "blockquote" || splitOutboundBody(outbound, reply).length !== 1) return {};
  const quoted = root(last.children);
  const run = await prisma.run.findUnique({
    where: { id: runId },
    select: { sourceMessage: { select: { id: true, blocks: true } } },
  });
  const received = run?.sourceMessage && botMessageContext(storedMessageBlocks(run.sourceMessage));
  if (!received || !quoted.children.length) return {};
  // Whole blocks in a row, links included: part of a sentence can say the opposite.
  const blocks = (tree: Root) =>
    `,${tree.children.map((block) => JSON.stringify(stringifyMarkdown(root([block])))).join()},`;
  if (!blocks(parse(received.text)).includes(blocks(quoted))) return {};
  const author = await prisma.bot.findUnique({
    where: { id: received.fromBotId },
    select: { name: true, color: true },
  });
  if (!author) return {};
  const avatar = parseBotAvatarValue(author.color);
  return {
    body: reply,
    quote: {
      author: { name: author.name },
      ...("color" in avatar ? { color: avatar.color } : {}),
      text: stringifyMarkdown(quoted).trimEnd(),
    },
  };
}
