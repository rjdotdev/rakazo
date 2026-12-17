import type { Prisma, PrismaClient } from "../database/client.js";
import { activeRunSelection } from "../threads/thread-listing.js";
import { ensureMemberThreads, isPrivateBot, memberVisibleWhere } from "./member-threads.js";

export function viewerActiveRuns(userId: string) {
  return {
    ...activeRunSelection,
    where: { ...activeRunSelection.where, thread: memberVisibleWhere(userId) },
  };
}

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
