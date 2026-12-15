import type { Actor, BotAnalytics, BotAnalyticsInput } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { isOwnerRole } from "../billing/billing.js";
import type { PrismaClient } from "../database/client.js";
import { runAsSystem } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { isSpaceOwner } from "../spaces/space-members.js";
import { canManageBotAccessRecord, visibleBotWhere } from "./bot-access.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How many people used a shared bot in the last `days` days, for its owner or a Space owner.
 * A person used it when they wrote in its chat (shared, their private one, or a team chat it
 * answers) or wrote a message that started one of its runs, as in a group chat. Only people with
 * an account count, the owner included; outside senders in a team chat have none. A person's
 * first use is their oldest message still kept, so pruned or cleared history can make an earlier
 * user count as new.
 */
export async function readBotAnalytics(
  prisma: PrismaClient,
  actor: Pick<Actor, "spaceId" | "userId">,
  input: Required<BotAnalyticsInput>,
  now = new Date(),
): Promise<BotAnalytics> {
  const spaceOwner = await isSpaceOwner(prisma, actor);
  const bot = await prisma.bot.findFirst({
    where: {
      id: input.botId,
      spaceId: actor.spaceId,
      AND: [visibleBotWhere(actor.userId, spaceOwner)],
    },
    select: { id: true, userId: true, access: true },
  });
  if (!bot) throw new IsolationError();
  if (!canManageBotAccessRecord(bot, actor.userId, spaceOwner)) {
    throw new ClientError(
      "FORBIDDEN",
      "Only this bot's owner or a Space owner can see its analytics.",
    );
  }
  if (!(await reachableByOthers(prisma, actor.spaceId, bot))) return null;

  const since = new Date(now.getTime() - input.days * DAY_MS);
  // Members' private chats are closed to everyone else, the owner included; only counts leave here.
  const [counts] = await runAsSystem(
    "count the people who use a bot for its analytics",
    () =>
      prisma.$queryRaw<Array<{ uniqueUsers: number; newUsers: number }>>`
      WITH sent AS (
        SELECT m."authorUserId" AS "userId", m."createdAt"
        FROM "messages" m
        JOIN "threads" t ON t."id" = m."threadId"
        LEFT JOIN "external_conversations" c ON c."id" = t."externalConversationId"
        WHERE t."spaceId" = ${actor.spaceId}
          AND (t."botId" = ${bot.id} OR t."memberBotId" = ${bot.id} OR c."botId" = ${bot.id})
          AND m."role" = 'user' AND m."authorUserId" IS NOT NULL
        UNION ALL
        SELECT m."authorUserId", m."createdAt"
        FROM "runs" r
        JOIN "messages" m ON m."id" = r."sourceMessageId"
        WHERE r."botId" = ${bot.id} AND r."spaceId" = ${actor.spaceId}
          AND m."role" = 'user' AND m."authorUserId" IS NOT NULL
      ), people AS (
        SELECT min("createdAt") AS "firstAt", max("createdAt") AS "lastAt"
        FROM sent GROUP BY "userId"
      )
      SELECT count(*) FILTER (WHERE "lastAt" >= ${since})::int AS "uniqueUsers",
        count(*) FILTER (WHERE "firstAt" >= ${since})::int AS "newUsers"
      FROM people`,
  );
  return { uniqueUsers: counts?.uniqueUsers ?? 0, newUsers: counts?.newUsers ?? 0 };
}

/** Whether someone besides its owner can reach it: anyone in the Space, its selected people, or a Space owner. */
async function reachableByOthers(
  prisma: PrismaClient,
  spaceId: string,
  bot: { id: string; userId: string; access: string },
): Promise<boolean> {
  const others = { spaceId, userId: { not: bot.userId } };
  if (bot.access !== "selected") {
    return Boolean(await prisma.spaceMember.findFirst({ where: others, select: { userId: true } }));
  }
  const selected = await prisma.spaceMember.findFirst({
    where: { ...others, botMembers: { some: { botId: bot.id } } },
    select: { userId: true },
  });
  if (selected) return true;
  // Roles are a comma-separated list, so the database only narrows; isOwnerRole decides.
  const owners = await prisma.spaceMember.findMany({
    where: { ...others, role: { contains: "owner" } },
    select: { role: true },
  });
  return owners.some((member) => isOwnerRole(member.role));
}
