import type { Actor, BotAnalytics, BotAnalyticsDays } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "../database/client.js";
import { runAsSystem } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { isSpaceOwner } from "../spaces/space-members.js";
import { visibleBotWhere } from "./bot-access.js";

const DAY_MS = 86_400_000;

async function ownedBot(
  prisma: Pick<PrismaClient, "bot" | "spaceMember">,
  actor: Pick<Actor, "spaceId" | "userId">,
  botId: string,
) {
  const spaceOwner = await isSpaceOwner(prisma, actor);
  const bot = await prisma.bot.findFirst({
    where: { id: botId, spaceId: actor.spaceId, AND: [visibleBotWhere(actor.userId, spaceOwner)] },
    select: { id: true, userId: true, minutesSavedPerRequest: true },
  });
  if (!bot) throw new IsolationError();
  if (bot.userId !== actor.userId) {
    throw new ClientError("FORBIDDEN", "Only this bot's owner can see analytics.");
  }
  return bot;
}

export async function getBotAnalytics(
  prisma: Pick<PrismaClient, "bot" | "spaceMember" | "message" | "run">,
  actor: Pick<Actor, "spaceId" | "userId">,
  input: { botId: string; days: BotAnalyticsDays },
  now = new Date(),
): Promise<BotAnalytics> {
  const bot = await ownedBot(prisma, actor, input.botId);
  const since = new Date(now.getTime() - input.days * DAY_MS);
  const request = { botId: bot.id, spaceId: actor.spaceId, trigger: "user" };
  const sent = {
    role: "user",
    authorUserId: { not: null },
    OR: [
      { thread: { spaceId: actor.spaceId, OR: [{ botId: bot.id }, { memberBotId: bot.id }] } },
      { sourceRuns: { some: { ...request, groupReplyOptional: false } } },
    ],
  };
  const completed = { ...request, status: "completed", completedAt: { gte: since } };
  const { inWindow, firstSeen, completedRequests } = await runAsSystem(
    "count a bot's usage for its owner",
    async () => {
      const [inWindow, firstSeen, completedRequests] = await Promise.all([
        prisma.message.groupBy({
          by: ["authorUserId"],
          where: { ...sent, createdAt: { gte: since } },
          _count: { _all: true },
        }),
        prisma.message.groupBy({
          by: ["authorUserId"],
          where: sent,
          having: { createdAt: { _min: { gte: since } } },
        }),
        prisma.run.count({
          where: {
            ...completed,
            OR: [{ groupReplyOptional: false }, { firstResponseAt: { not: null } }],
          },
        }),
      ]);
      return { inWindow, firstSeen, completedRequests };
    },
  );
  return {
    days: input.days,
    activeUsers: inWindow.length,
    newUsers: firstSeen.length,
    messages: inWindow.reduce((sum, row) => sum + row._count._all, 0),
    completedRequests,
    minutesPerRequest: bot.minutesSavedPerRequest,
  };
}

export async function setBotMinutesSaved(
  prisma: Pick<PrismaClient, "bot" | "spaceMember">,
  actor: Pick<Actor, "spaceId" | "userId">,
  input: { botId: string; minutes: number | null },
): Promise<void> {
  const bot = await ownedBot(prisma, actor, input.botId);
  const { count } = await prisma.bot.updateMany({
    where: { id: bot.id, spaceId: actor.spaceId, userId: actor.userId },
    data: { minutesSavedPerRequest: input.minutes },
  });
  if (count !== 1) throw new ClientError("FORBIDDEN", "Only this bot's owner can see analytics.");
}
