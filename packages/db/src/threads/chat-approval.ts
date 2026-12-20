import type { ChatPendingApprovalCandidate, ChatPendingApprovalSelection } from "@rakazo/core";
import {
  BACKGROUND_HELPER_TRIGGER,
  isApprovalAskBlock,
  isSecretAskBlock,
  selectSingleChatPendingApproval,
} from "@rakazo/core";
import type { PrismaClient } from "../database/client.js";
import { storedMessageBlocks } from "./message-blocks.js";

export type ChatApprovalReader = Pick<PrismaClient, "run" | "message" | "externalEffect">;

export async function loadThreadPendingApproval(
  db: ChatApprovalReader,
  input: {
    threadId: string;
    spaceId: string;
    actorUserId: string;
    sourceMessageId?: string;
    nowMs?: number;
  },
): Promise<ChatPendingApprovalSelection> {
  let maxMessageSeq: number | undefined;
  if (input.sourceMessageId) {
    const source = await db.message.findFirst({
      where: { id: input.sourceMessageId, threadId: input.threadId, role: "user" },
      select: { id: true, seq: true },
    });
    if (!source) return { kind: "unauthorized" };
    maxMessageSeq = source.seq;
  }

  const waitingRuns = await db.run.findMany({
    where: {
      spaceId: input.spaceId,
      status: "waiting_input",
      OR: [
        { threadId: input.threadId },
        { trigger: BACKGROUND_HELPER_TRIGGER, sourceMessage: { threadId: input.threadId } },
      ],
    },
    select: { id: true, status: true, userId: true, spaceId: true, trigger: true },
  });
  if (waitingRuns.length === 0) return { kind: "none" };

  const runById = new Map(waitingRuns.map((run) => [run.id, run]));
  const messages = await db.message.findMany({
    where: {
      threadId: input.threadId,
      role: "bot",
      runId: { in: waitingRuns.map((run) => run.id) },
    },
    select: { id: true, seq: true, runId: true, createdAt: true, blocks: true },
  });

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
  const [effects, mcpMessages] = await Promise.all([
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
  ]);
  const effectById = new Map(effects.map((effect) => [effect.id, effect]));
  const hasPendingMcpCard = mcpMessages.some((message) =>
    storedMessageBlocks(message).some(
      (block) => block.kind === "mcp_approval" && (block.status ?? "pending") === "pending",
    ),
  );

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
    spaceId: input.spaceId,
    candidates,
    hasOtherPendingCard: hasSecretAsk || hasPendingMcpCard,
    maxMessageSeq,
    nowMs: input.nowMs,
  });
}

/** Verifies single-card, sequence, expiry, and sensitivity rules inside the locked answer tx. */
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
    nowMs?: number;
  },
): Promise<boolean> {
  const selection = await loadThreadPendingApproval(db, {
    threadId: input.threadId,
    spaceId: input.spaceId,
    actorUserId: input.answeredByUserId,
    sourceMessageId: input.sourceMessageId,
    nowMs: input.nowMs,
  });
  return (
    selection.kind === "eligible" &&
    selection.approval.runId === input.runId &&
    selection.approval.messageId === input.messageId &&
    selection.approval.approvalEffectId === input.approvalEffectId
  );
}
