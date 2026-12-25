import type { PrismaClient } from "@rakazo/db";

/**
 * The name of the bot that wrote a message, or for a notice about a person's message, the bot
 * answering that conversation; undefined without either.
 */
export async function messageBotName(
  prisma: Pick<PrismaClient, "message" | "bot">,
  messageId: string | null,
): Promise<string | undefined> {
  if (!messageId) return undefined;
  const message = await prisma.message.findUnique({
    where: { id: messageId },
    select: {
      botId: true,
      thread: { select: { externalConversation: { select: { botId: true } } } },
    },
  });
  const botId = message?.botId ?? message?.thread.externalConversation?.botId;
  if (!botId) return undefined;
  const bot = await prisma.bot.findUnique({
    where: { id: botId },
    select: { name: true },
  });
  return bot?.name;
}
