import type { PrismaClient } from "@rakazo/db";
import { isPrivateBot } from "@rakazo/db";

/**
 * Executor dep answering "does this chat reach a chat app?" — one indexed query
 * per run, and none when the messaging surface is absent.
 */
export function createMessagingContextLoader(prisma: PrismaClient) {
  return {
    hasIdentity: async (
      bot: { id: string; userId: string; conversationMode: string },
      privateMemberUserId: string | null,
    ): Promise<boolean> => {
      // A private bot's shared chat belongs to no one's chat app.
      const userId = privateMemberUserId ?? (isPrivateBot(bot) ? null : bot.userId);
      if (!userId) return false;
      const identity = await prisma.messagingIdentity.findUnique({
        where: { botId_userId: { botId: bot.id, userId } },
        select: { id: true },
      });
      return identity !== null;
    },
  };
}

/**
 * The linked DM is one person's chat: the owner's for a shared chat, the member's for their
 * private chat. Another member's run on this bot, such as a reply to their message_bot, stays
 * in the app instead of reaching that person's chat app.
 */
export async function linkedIdentity(
  prisma: Pick<PrismaClient, "messagingIdentity">,
  run: {
    botId: string;
    userId: string;
    bot: { conversationMode: string };
    thread: { memberUserId: string | null };
  },
) {
  const member = run.thread.memberUserId;
  if (!member && isPrivateBot(run.bot)) return undefined;
  const identity = await prisma.messagingIdentity.findUnique({
    where: { botId_userId: { botId: run.botId, userId: member ?? run.userId } },
  });
  return identity?.userId === run.userId ? identity : undefined;
}
