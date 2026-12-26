import { BACKGROUND_HELPER_TRIGGER } from "@rakazo/core";
import { isOwnerRole } from "../billing/billing.js";
import type { Prisma, PrismaClient } from "../database/client.js";
import { Prisma as PrismaNamespace } from "../database/client.js";

/** Starts the workspace id of every chat that came through someone's Telegram Business account. */
const BUSINESS_WORKSPACE_PREFIX = "biz:";

type Conversation = { workspaceId: string; userId: string };

/** The person a Business chat is private to; null for a shared channel. */
export function businessChatMember(conversation: Conversation | null | undefined): string | null {
  return conversation?.workspaceId.startsWith(BUSINESS_WORKSPACE_PREFIX)
    ? conversation.userId
    : null;
}

/** Business chats of anyone but this member, whatever their role in the Space; all without one. */
export function othersBusinessChatWhere(userId: string | undefined) {
  return {
    workspaceId: { startsWith: BUSINESS_WORKSPACE_PREFIX },
    userId: { not: userId },
  } satisfies Prisma.ExternalConversationWhereInput;
}

/** Keeps other members' Business chats out of a list of threads. */
export function businessVisibleWhere(userId: string | undefined) {
  return {
    externalConversation: { isNot: othersBusinessChatWhere(userId) },
  } satisfies Prisma.ThreadWhereInput;
}

/** `businessVisibleWhere` for raw SQL over `threads t`. */
export function businessVisibleSql(userId: string): Prisma.Sql {
  return PrismaNamespace.sql`NOT EXISTS (
    SELECT 1 FROM external_conversations ec
    WHERE ec.id = t."externalConversationId" AND ec."userId" <> ${userId}
      AND starts_with(ec."workspaceId", ${BUSINESS_WORKSPACE_PREFIX}))`;
}

/**
 * Raw SQL for the Business chat the thread `threadId` works for: its own, or the one a background
 * helper's thread was started from, through any helpers in between. Follows the runs that started
 * them, because history retention deletes the messages that did.
 */
function businessChatSql(threadId: Prisma.Sql): Prisma.Sql {
  return PrismaNamespace.sql`(
    WITH RECURSIVE started(id) AS (
      SELECT ${threadId}
      UNION
      SELECT origin."threadId" FROM started
      JOIN threads t ON t.id = started.id AND t."helperBotId" IS NOT NULL
      JOIN runs helper ON helper."threadId" = t.id AND helper.trigger = ${BACKGROUND_HELPER_TRIGGER}
      JOIN runs origin ON origin.id = helper."delegatedFromRunId")
    SELECT chat.id AS "threadId", ec."userId" AS "memberUserId"
    FROM started
    JOIN threads chat ON chat.id = started.id
    JOIN external_conversations ec ON ec.id = chat."externalConversationId"
    WHERE starts_with(ec."workspaceId", ${BUSINESS_WORKSPACE_PREFIX}))`;
}

/** Raw SQL that keeps out work for other members' Business chats, helpers' included. */
export function businessWorkVisibleSql(threadId: Prisma.Sql, userId: string): Prisma.Sql {
  return PrismaNamespace.sql`NOT EXISTS (
    SELECT 1 FROM ${businessChatSql(threadId)} business WHERE business."memberUserId" <> ${userId})`;
}

/** Reads rows through `businessWorkVisibleSql`, which Postgres takes far longer to compile than run. */
export function readBusinessWork<Row>(
  prisma: Pick<PrismaClient, "$transaction">,
  query: Prisma.Sql,
): Promise<Row[]> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL jit = off`;
    return tx.$queryRaw<Row[]>(query);
  });
}

/**
 * The Business chat of the thread a run works in. Kept apart from `privateMemberOfRun`, which would
 * also open their private pages and computer to a customer.
 */
export async function businessChatOfThreadId(
  prisma: Pick<PrismaClient, "$queryRaw">,
  threadId: string,
): Promise<{ threadId: string; memberUserId: string } | null> {
  const [chat] = await prisma.$queryRaw<Array<{ threadId: string; memberUserId: string }>>`
    SELECT business."threadId", business."memberUserId"
    FROM ${businessChatSql(PrismaNamespace.sql`${threadId}::text`)} business`;
  return chat ?? null;
}

/** `businessChatOfThreadId` for a loaded thread, read only where there can be one. */
export async function businessChatOfThread(
  prisma: Pick<PrismaClient, "$queryRaw">,
  thread: { id: string; externalConversationId: string | null; helperBotId: string | null },
) {
  return thread.externalConversationId || thread.helperBotId
    ? businessChatOfThreadId(prisma, thread.id)
    : null;
}

/**
 * Whether anyone besides `memberUserId` can reach `bot`'s computer: another Space member when the
 * bot or its computer is Space-wide, or another Space owner or selected bot member when restricted.
 */
export async function businessComputerSharedWithOthers(
  prisma: Partial<Pick<PrismaClient, "spaceMember" | "botMember">>,
  bot: {
    id: string;
    spaceId: string;
    access?: string | null;
    computer?: { scope?: string | null } | null;
  },
  memberUserId: string,
): Promise<boolean> {
  if (typeof prisma.spaceMember?.findMany !== "function") return true;
  const others = await prisma.spaceMember.findMany({
    where: { spaceId: bot.spaceId, userId: { not: memberUserId } },
    select: { userId: true, role: true },
  });
  if (others.length === 0) return false;
  if (bot.access !== "selected" || bot.computer?.scope === "team") return true;
  if (others.some((member) => isOwnerRole(member.role))) return true;
  if (typeof prisma.botMember?.findFirst !== "function") return true;
  const otherBotMember = await prisma.botMember.findFirst({
    where: { botId: bot.id, userId: { not: memberUserId } },
    select: { userId: true },
  });
  return Boolean(otherBotMember);
}
