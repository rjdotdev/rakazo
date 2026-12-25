import type { PrismaClient } from "../database/client.js";
import { Prisma } from "../database/client.js";
import { activeRunSelection } from "../threads/thread-listing.js";
import { businessThreadsSql, businessVisibleWhere } from "./business-chats.js";
import { ensureMemberThreads, isPrivateBot, memberVisibleWhere } from "./member-threads.js";

/** A bot's active runs as a viewer may know of them: another member's private or Business chat stays idle. */
export function viewerActiveRuns(userId: string) {
  return {
    ...activeRunSelection,
    where: {
      ...activeRunSelection.where,
      thread: { ...memberVisibleWhere(userId), ...businessVisibleWhere(userId) },
    },
  };
}

/**
 * Raw SQL over `events e`: a bot's events a member may read. On a private bot their own chat's,
 * on a shared one all but those of another member's Business chat and of helpers started there.
 */
export function botEventsVisibleSql(
  bot: { conversationMode?: string | null },
  userId: string,
): Prisma.Sql {
  return isPrivateBot(bot)
    ? Prisma.sql`EXISTS (
        SELECT 1 FROM threads t WHERE t.id = e."threadId" AND t."memberUserId" = ${userId})`
    : Prisma.sql`NOT EXISTS (
        SELECT 1 FROM ${businessThreadsSql} business
        WHERE business.id = e."threadId" AND business."memberUserId" <> ${userId})`;
}

/**
 * A private bot shows each member their own chat: its thread, unread state and runs come from
 * that chat alone, never the shared one or another member's.
 */
export function withViewerThread<
  Thread extends { id: string },
  T extends {
    conversationMode: string;
    thread: Thread | null;
    memberThreads: Thread[];
    runs: Array<{ threadId: string }>;
  },
>(bot: T): Omit<T, "memberThreads"> {
  const { memberThreads, ...rest } = bot;
  if (!isPrivateBot(bot)) return rest;
  const thread = memberThreads[0] ?? null;
  return { ...rest, thread, runs: bot.runs.filter((run) => run.threadId === thread?.id) };
}

/** Gives the viewer a chat with each private bot in these Spaces before the roster reads them. */
async function ensureViewerMemberThreads(
  prisma: PrismaClient,
  where: Prisma.BotWhereInput,
  userId: string,
) {
  const bots = await prisma.bot.findMany({
    where: { ...where, conversationMode: "private" },
    select: { id: true, spaceId: true, conversationMode: true },
  });
  const bySpace = new Map<string, string[]>();
  for (const bot of bots.filter(isPrivateBot))
    bySpace.set(bot.spaceId, [...(bySpace.get(bot.spaceId) ?? []), bot.id]);
  for (const [spaceId, botIds] of bySpace) {
    await ensureMemberThreads(prisma, { spaceId, userId, botIds });
  }
}

/**
 * Reads bots after giving the viewer their private chats, and once more when a bot switched to
 * private between the two, so the list always has a chat for every bot.
 */
export async function readWithViewerThreads<
  Row extends { conversationMode?: string | null; memberThreads: unknown[] },
>(
  prisma: PrismaClient,
  where: Prisma.BotWhereInput,
  userId: string,
  read: () => Promise<Row[]>,
  firstRows?: Row[],
): Promise<Row[]> {
  const rows = firstRows ?? (await read());
  if (!rows.some((row) => isPrivateBot(row) && row.memberThreads.length === 0)) return rows;
  await ensureViewerMemberThreads(prisma, where, userId);
  return read();
}
