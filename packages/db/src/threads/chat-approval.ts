import type { ChatPendingApprovalCandidate, ChatPendingApprovalSelection } from "@rakazo/core";
import {
  BACKGROUND_HELPER_TRIGGER,
  isApprovalAskBlock,
  isSecretAskBlock,
  selectSingleChatPendingApproval,
} from "@rakazo/core";
import type { PrismaClient } from "../database/client.js";
import { storedMessageBlocks } from "./message-blocks.js";
import { storedReplyQuotes } from "./messages.js";

export type ChatApprovalReader = Pick<
  PrismaClient,
  "run" | "message" | "externalEffect" | "steeringMessage"
>;

export type ChatApprovalSourceMessage = {
  id: string;
  seq: number;
  authorUserId?: string | null;
  replyToMessageId?: string | null;
  replyQuotes?: unknown;
};

export async function loadThreadPendingApproval(
  db: ChatApprovalReader,
  input: {
    threadId: string;
    spaceId: string;
    actorUserId: string;
    actorBotId?: string;
    sourceMessageId?: string;
    sourceMessage?: ChatApprovalSourceMessage;
    callerRunId?: string;
    nowMs?: number;
  },
): Promise<ChatPendingApprovalSelection> {
  // Check waiting runs first so idle user turns only pay one query.
  const waitingRuns = await db.run.findMany({
    where: {
      spaceId: input.spaceId,
      status: "waiting_input",
      OR: [
        { threadId: input.threadId },
        { trigger: BACKGROUND_HELPER_TRIGGER, sourceMessage: { threadId: input.threadId } },
      ],
    },
    select: { id: true, status: true, userId: true, botId: true, spaceId: true, trigger: true },
  });
  if (waitingRuns.length === 0) return { kind: "none" };

  const runById = new Map(waitingRuns.map((run) => [run.id, run]));
  const [source, messages] = await Promise.all([
    input.sourceMessageId
      ? input.sourceMessage && input.sourceMessage.id === input.sourceMessageId
        ? Promise.resolve(input.sourceMessage)
        : db.message.findFirst({
            where: { id: input.sourceMessageId, threadId: input.threadId, role: "user" },
            select: {
              id: true,
              seq: true,
              authorUserId: true,
              replyToMessageId: true,
              replyQuotes: true,
            },
          })
      : Promise.resolve(null),
    db.message.findMany({
      where: {
        threadId: input.threadId,
        role: "bot",
        runId: { in: waitingRuns.map((run) => run.id) },
      },
      select: { id: true, seq: true, runId: true, createdAt: true, blocks: true },
    }),
  ]);
  if (
    input.sourceMessageId &&
    (!source || (source.authorUserId != null && source.authorUserId !== input.actorUserId))
  ) {
    return { kind: "unauthorized" };
  }

  const rawCards: Array<{
    messageId: string;
    messageSeq: number;
    runId: string;
    createdAt: Date;
    block: Extract<ReturnType<typeof storedMessageBlocks>[number], { kind: "ask" }>;
  }> = [];
  let hasSecretAsk = false;
  for (const message of messages) {
    if (!message.runId || !runById.has(message.runId)) continue;
    for (const block of storedMessageBlocks(message)) {
      if (block.kind !== "ask") continue;
      if (isSecretAskBlock(block) && block.status !== "answered") {
        hasSecretAsk = true;
        continue;
      }
      if (isApprovalAskBlock(block) && block.status !== "answered") {
        rawCards.push({
          messageId: message.id,
          messageSeq: message.seq,
          runId: message.runId,
          createdAt: message.createdAt,
          block,
        });
      }
    }
  }
  if (rawCards.length === 0) return { kind: "none" };

  const effectIds = [
    ...new Set(
      rawCards.flatMap((card) =>
        card.block.approvalEffectId ? [card.block.approvalEffectId] : [],
      ),
    ),
  ];
  const [effects, mcpMessages, newerUserMessage, claimedSteering] = await Promise.all([
    effectIds.length > 0
      ? db.externalEffect.findMany({
          where: { id: { in: effectIds }, spaceId: input.spaceId },
          select: {
            id: true,
            runId: true,
            spaceId: true,
            kind: true,
            status: true,
            request: true,
            batchActions: true,
          },
        })
      : Promise.resolve([]),
    hasSecretAsk
      ? Promise.resolve([])
      : db.message.findMany({
          where: {
            threadId: input.threadId,
            role: "bot",
            blocks: { array_contains: [{ kind: "mcp_approval" }] },
          },
          select: { id: true, blocks: true },
        }),
    source
      ? db.message.findFirst({
          where: {
            threadId: input.threadId,
            role: "user",
            seq: { gt: source.seq },
            OR: [{ authorUserId: input.actorUserId }, { authorUserId: null }],
          },
          select: { id: true },
        })
      : Promise.resolve(null),
    input.callerRunId
      ? db.steeringMessage.findFirst({
          where: {
            runId: input.callerRunId,
            claimedAt: { not: null },
            ...(input.sourceMessageId ? { messageId: { not: input.sourceMessageId } } : {}),
          },
          select: { id: true },
        })
      : Promise.resolve(null),
  ]);
  const effectById = new Map(effects.map((effect) => [effect.id, effect]));
  const hasPendingMcpCard = mcpMessages.some((message) =>
    storedMessageBlocks(message).some(
      (block) => block.kind === "mcp_approval" && (block.status ?? "pending") === "pending",
    ),
  );

  const replyTargetIds = new Set<string>();
  if (source?.replyToMessageId) replyTargetIds.add(source.replyToMessageId);
  if (source) {
    for (const quote of storedReplyQuotes(source)) replyTargetIds.add(quote.messageId);
  }

  const candidates: ChatPendingApprovalCandidate[] = rawCards.map((card) => {
    const run = runById.get(card.runId)!;
    const effect = card.block.approvalEffectId
      ? effectById.get(card.block.approvalEffectId)
      : undefined;
    return {
      threadId: input.threadId,
      runId: run.id,
      runStatus: run.status,
      runUserId: run.userId,
      runBotId: run.botId,
      runSpaceId: run.spaceId,
      trigger: run.trigger,
      messageId: card.messageId,
      messageSeq: card.messageSeq,
      createdAt: card.createdAt,
      block: card.block,
      ...(effect ? { effect } : {}),
    };
  });

  return selectSingleChatPendingApproval({
    actorUserId: input.actorUserId,
    actorBotId: input.actorBotId,
    spaceId: input.spaceId,
    candidates,
    hasOtherPendingCard: hasSecretAsk || hasPendingMcpCard,
    maxMessageSeq: source?.seq,
    replyTargetIds: replyTargetIds.size > 0 ? [...replyTargetIds] : undefined,
    supersededByNewerMessage: Boolean(newerUserMessage || claimedSteering),
    nowMs: input.nowMs,
  });
}

/** Verifies single-card, bot, quote, sequence, superseding, expiry, and sensitivity rules under the thread lock. */
export async function verifyChatApprovalInTx(
  db: ChatApprovalReader,
  input: {
    threadId: string;
    spaceId: string;
    runId: string;
    messageId: string;
    answeredByUserId: string;
    approvalEffectId?: string;
    sourceMessageId: string;
    actorBotId: string;
    callerRunId: string;
    nowMs?: number;
  },
): Promise<boolean> {
  const selection = await loadThreadPendingApproval(db, {
    threadId: input.threadId,
    spaceId: input.spaceId,
    actorUserId: input.answeredByUserId,
    actorBotId: input.actorBotId,
    sourceMessageId: input.sourceMessageId,
    callerRunId: input.callerRunId,
    nowMs: input.nowMs,
  });
  return (
    selection.kind === "eligible" &&
    selection.approval.runId === input.runId &&
    selection.approval.messageId === input.messageId &&
    selection.approval.approvalEffectId === input.approvalEffectId
  );
}
