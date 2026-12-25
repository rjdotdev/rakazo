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
    WHERE r."threadId" = t.id AND t."helperBotId" IS NOT NULL LIMIT 1) helper ON true
  LEFT JOIN runs origin ON origin.id = helper."delegatedFromRunId"
  LEFT JOIN threads chat
    ON chat.id = CASE WHEN t."helperBotId" IS NULL THEN t.id ELSE origin."threadId" END
  LEFT JOIN external_conversations ec ON ec.id = chat."externalConversationId"
  WHERE starts_with(ec."workspaceId", ${BUSINESS_WORKSPACE_PREFIX})
    OR (chat.id IS NULL AND t."memberUserId" IS NULL))`;

/** Marks a file an account import restored, which no longer has its chat to be traced to. */
const IMPORTED_BUSINESS_FILE = "business-file:";

export function importedBusinessFile(artifactId: string, memberUserId: string) {
  return { memberUserId, clientNonce: `${IMPORTED_BUSINESS_FILE}${artifactId}` };
}

/**
 * Raw SQL over `artifacts a`: files received in a Business chat or made there by a run or its
 * helper, whether or not they were saved as private.
 */
export const businessFileSql = PrismaNamespace.sql`(
  starts_with(a."clientNonce", ${IMPORTED_BUSINESS_FILE}) OR EXISTS (
    SELECT 1 FROM external_conversations ec
    WHERE starts_with(ec."workspaceId", ${BUSINESS_WORKSPACE_PREFIX}) AND ec.id IN (
      SELECT m."externalConversationId"
      FROM unnest(ARRAY[split_part(a."clientNonce", ':', 2), split_part(a."clientNonce", ':', 3)])
        AS part
      JOIN external_messages m ON m.id = part
      WHERE starts_with(a."clientNonce", 'teamchat-attachment:')))
  OR EXISTS (
    SELECT 1 FROM runs r JOIN ${businessThreadsSql} business ON business.id = r."threadId"
    WHERE r.id = a."runId"))`;

/**
 * The Business chat of the thread a run works in, read only where there can be one.
 * Kept apart from `privateMemberOfRun`, which would also open their private pages and computer
 * to a customer.
 */
export async function businessChatOfThread(
  prisma: Pick<PrismaClient, "$queryRaw">,
  thread: { id: string; externalConversationId: string | null; helperBotId: string | null },
): Promise<{ threadId: string; memberUserId: string } | null> {
  if (!thread.externalConversationId && !thread.helperBotId) return null;
  const [chat] = await prisma.$queryRaw<Array<{ threadId: string; memberUserId: string }>>`
    SELECT business."threadId", business."memberUserId" FROM ${businessThreadsSql} business
    WHERE business.id = ${thread.id}`;
  return chat ?? null;
}
