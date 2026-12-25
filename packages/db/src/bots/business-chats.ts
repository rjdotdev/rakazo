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
 * Raw SQL listing every thread of a Business chat by `id`, itself or a background helper's started
 * there, with the chat's own thread and the person it is private to. The run that started a helper
 * leads to its chat, because history retention deletes the message that did. A helper without
 * that run stays private to the person it works for.
 */
export const businessThreadsSql = PrismaNamespace.sql`(
  SELECT t.id, COALESCE(chat.id, t.id) AS "threadId",
    COALESCE(ec."userId", t."userId") AS "memberUserId"
  FROM threads t
  LEFT JOIN LATERAL (
    SELECT r."delegatedFromRunId" FROM runs r
    WHERE r."threadId" = t.id AND t."helperBotId" IS NOT NULL
      AND r."delegatedFromRunId" IS NOT NULL LIMIT 1) helper ON true
  LEFT JOIN runs origin ON origin.id = helper."delegatedFromRunId"
  LEFT JOIN threads chat
    ON chat.id = CASE WHEN t."helperBotId" IS NULL THEN t.id ELSE origin."threadId" END
  LEFT JOIN external_conversations ec ON ec.id = chat."externalConversationId"
  WHERE starts_with(ec."workspaceId", ${BUSINESS_WORKSPACE_PREFIX})
    OR (chat.id IS NULL AND t."memberUserId" IS NULL))`;

/**
 * The Business chat of the thread a run works in. Kept apart from `privateMemberOfRun`, which would
 * also open their private pages and computer to a customer.
 */
export async function businessChatOfThreadId(
  prisma: Pick<PrismaClient, "$queryRaw">,
  threadId: string,
): Promise<{ threadId: string; memberUserId: string } | null> {
  const [chat] = await prisma.$queryRaw<Array<{ threadId: string; memberUserId: string }>>`
    SELECT business."threadId", business."memberUserId" FROM ${businessThreadsSql} business
    WHERE business.id = ${threadId}`;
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
