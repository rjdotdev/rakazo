import { ACTIVE_RUN_STATUSES } from "@rakazo/core";
import type { Prisma, PrismaClient } from "../database/client.js";
import { Prisma as PrismaNamespace } from "../database/client.js";
import { runAsSystem } from "../database/row-security.js";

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

/** Marks a file an account import restored, which no longer has its chat to be traced to. */
const IMPORTED_BUSINESS_FILE = "business-file:";

export function importedBusinessFile(artifactId: string, memberUserId: string) {
  return { memberUserId, clientNonce: `${IMPORTED_BUSINESS_FILE}${artifactId}` };
}

/** Raw SQL joining `artifacts a` to the Business chat `ec` it was received or made in. */
const businessFileChatSql = PrismaNamespace.sql`
    FROM external_conversations ec
    WHERE starts_with(ec."workspaceId", ${BUSINESS_WORKSPACE_PREFIX}) AND ec.id IN (
      SELECT m."externalConversationId"
      FROM unnest(ARRAY[split_part(a."clientNonce", ':', 2), split_part(a."clientNonce", ':', 3)])
        AS part
      JOIN external_messages m ON m.id = part
      WHERE starts_with(a."clientNonce", 'teamchat-attachment:')
      UNION ALL
      SELECT chat."externalConversationId" FROM runs r
      JOIN threads t ON t.id = r."threadId"
      JOIN runs origin
        ON origin.id = CASE WHEN t."helperBotId" IS NULL THEN r.id ELSE r."delegatedFromRunId" END
      JOIN threads chat ON chat.id = origin."threadId"
      WHERE r.id = a."runId")`;

/**
 * Raw SQL over `artifacts a`: files received in a Business chat or made there by a run or its
 * helper, whether or not they were saved as private.
 */
export const businessFileSql = PrismaNamespace.sql`(
  starts_with(a."clientNonce", ${IMPORTED_BUSINESS_FILE}) OR EXISTS (
    SELECT 1 ${businessFileChatSql}))`;

type BusinessFile = { id: string; mimeType: string; conversationId: string; memberUserId: string };

/**
 * Which of these files belong to a Business chat, and to whom. Row security hides another
 * member's private files, so a caller that must keep them hidden reads as the system.
 */
export function businessFiles(
  prisma: Pick<PrismaClient, "$queryRaw">,
  spaceId: string,
  artifactIds: string[],
): Promise<BusinessFile[]> {
  if (!artifactIds.length) return Promise.resolve([]);
  return runAsSystem(
    "find Business chat files on a computer",
    () => prisma.$queryRaw<BusinessFile[]>`
      SELECT a.id, a."mimeType", chat.id AS "conversationId", chat."userId" AS "memberUserId"
      FROM artifacts a
      CROSS JOIN LATERAL (SELECT ec.id, ec."userId" ${businessFileChatSql}) chat
      WHERE a."spaceId" = ${spaceId} AND a.id = ANY(${artifactIds})`,
  );
}

/** The bots of a Space that answer Business chats. */
export async function businessChatBots(
  prisma: Pick<PrismaClient, "externalConversation">,
  spaceId: string,
): Promise<string[]> {
  const chats = await prisma.externalConversation.findMany({
    where: { spaceId, workspaceId: { startsWith: BUSINESS_WORKSPACE_PREFIX } },
    distinct: ["botId"],
    select: { botId: true },
  });
  return chats.map((chat) => chat.botId);
}

/** Those of a Space's Business chat files that no started run of their chat, or its helper, still uses. */
export async function endedBusinessFiles<T extends Pick<BusinessFile, "conversationId">>(
  prisma: Pick<PrismaClient, "run">,
  spaceId: string,
  files: T[],
): Promise<T[]> {
  if (!files.length) return [];
  const chat = { externalConversationId: { in: files.map((file) => file.conversationId) } };
  // A run that has not started copies the files it needs itself.
  const runs = await runAsSystem("find runs still using Business chat files", () =>
    prisma.run.findMany({
      where: {
        spaceId,
        status: { in: [...ACTIVE_RUN_STATUSES] },
        startedAt: { not: null },
        OR: [
          { thread: chat },
          { thread: { helperBotId: { not: null } }, sourceMessage: { thread: chat } },
        ],
      },
      select: {
        thread: { select: { externalConversationId: true } },
        sourceMessage: { select: { thread: { select: { externalConversationId: true } } } },
      },
    }),
  );
  const inUse = new Set(
    runs.flatMap((run) => [
      run.thread.externalConversationId,
      run.sourceMessage?.thread.externalConversationId,
    ]),
  );
  return files.filter((file) => !inUse.has(file.conversationId));
}

/**
 * The Business chat a run works in, itself or as a background helper started there, and
 * the person it is private to. Kept apart from `privateMemberOfRun`, which would also open their
 * private pages and computer to a customer.
 */
export async function businessChatOfRun(
  prisma: Pick<PrismaClient, "run">,
  runId: string,
): Promise<{ threadId: string; memberUserId: string } | null> {
  const externalConversation = { select: { workspaceId: true, userId: true } };
  const row = await prisma.run.findUnique({
    where: { id: runId },
    select: {
      thread: { select: { id: true, helperBotId: true, externalConversation } },
      sourceMessage: { select: { thread: { select: { id: true, externalConversation } } } },
    },
  });
  const chat = row?.thread.helperBotId ? row.sourceMessage?.thread : row?.thread;
  const memberUserId = businessChatMember(chat?.externalConversation);
  return chat && memberUserId ? { threadId: chat.id, memberUserId } : null;
}
