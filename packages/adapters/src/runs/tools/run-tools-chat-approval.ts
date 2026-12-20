import type { ChatPendingApprovalCandidate, ChatPendingApprovalSelection } from "@rakazo/core";
import {
  BACKGROUND_HELPER_TRIGGER,
  isApprovalAskBlock,
  isSecretAskBlock,
  selectSingleChatPendingApproval,
} from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { storedMessageBlocks } from "@rakazo/db";
import { z } from "zod";
import type { RunContext } from "../assembly/run-context.js";
import { refusal } from "../turn/tool-refusal.js";
import { wakeRun } from "../wakeups/wake-run.js";

const ResolvePendingApprovalArgsSchema = z.strictObject({
  message_id: z.string().trim().min(1),
  approval_effect_id: z.string().trim().min(1),
  decision: z.enum(["allow", "deny"]),
});

const REFUSALS: Record<
  Exclude<ChatPendingApprovalSelection["kind"], "eligible">,
  [string, string]
> = {
  none: ["no_pending_approval", "No eligible pending approval card was found in this chat."],
  multiple: [
    "multiple_pending_approvals",
    "More than one approval card is pending in this chat; ask the user to answer on the card.",
  ],
  sensitive: [
    "sensitive_approval",
    "This approval card requires answering directly on the card instead of in chat.",
  ],
  expired: ["approval_expired", "This approval card has expired and cannot be answered."],
  unauthorized: [
    "unauthorized_actor",
    "Only the user who owns this approval request can answer it.",
  ],
  missing_effect: [
    "approval_effect_missing",
    "This approval card is no longer awaiting a decision.",
  ],
};

/** Returns the sole eligible pending approval card on an owner's direct user chat turn. */
export async function loadPendingApprovalForTurn(
  deps: { prisma: PrismaClient; now?: () => Date },
  input: {
    run: { trigger: string; spaceId: string; userId: string };
    threadId: string;
    ownerStartedRun: boolean;
    nonOwnerChatRun: boolean;
    hasTurnCheckpoint: boolean;
    currentTurnRole: string | undefined;
  },
) {
  if (
    input.run.trigger !== "user" ||
    !input.ownerStartedRun ||
    input.nonOwnerChatRun ||
    input.hasTurnCheckpoint ||
    input.currentTurnRole !== "user"
  ) {
    return undefined;
  }
  const selection = await loadThreadPendingApproval(deps.prisma, {
    threadId: input.threadId,
    spaceId: input.run.spaceId,
    actorUserId: input.run.userId,
    nowMs: (deps.now?.() ?? new Date()).getTime(),
  });
  return selection.kind === "eligible" ? selection.approval : undefined;
}

async function loadThreadPendingApproval(
  prisma: PrismaClient,
  input: {
    threadId: string;
    spaceId: string;
    actorUserId: string;
    nowMs?: number;
  },
): Promise<ChatPendingApprovalSelection> {
  const waitingRuns = await prisma.run.findMany({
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
  const messages = await prisma.message.findMany({
    where: {
      threadId: input.threadId,
      role: "bot",
      runId: { in: waitingRuns.map((run) => run.id) },
    },
    select: { id: true, runId: true, createdAt: true, blocks: true },
  });

  const rawCards: Array<{
    messageId: string;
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
      ? prisma.externalEffect.findMany({
          where: { id: { in: effectIds }, spaceId: input.spaceId },
          select: { id: true, runId: true, spaceId: true, kind: true, status: true, request: true },
        })
      : Promise.resolve([]),
    hasSecretAsk
      ? Promise.resolve([])
      : prisma.message.findMany({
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
    nowMs: input.nowMs,
  });
}

async function checkAlreadyResolved(
  ctx: RunContext,
  input: {
    threadId: string;
    messageId: string;
    approvalEffectId: string;
    decision: "allow" | "deny";
    sourceMessageId: string;
  },
) {
  const target = await ctx.deps.prisma.message.findFirst({
    where: { id: input.messageId, threadId: input.threadId, role: "bot" },
    select: { id: true, runId: true, blocks: true },
  });
  if (!target) return null;
  const ask = storedMessageBlocks(target).find(
    (block) => block.kind === "ask" && block.approvalEffectId === input.approvalEffectId,
  );
  if (ask?.kind !== "ask" || ask.status !== "answered") return null;
  const targetRun = target.runId
    ? await ctx.deps.prisma.run.findFirst({
        where: { id: target.runId, spaceId: ctx.run.spaceId },
        select: { id: true, userId: true, spaceId: true },
      })
    : null;
  if (!targetRun || targetRun.userId !== ctx.run.userId) {
    return refusal(...REFUSALS.unauthorized);
  }
  if (
    !ask.expired &&
    ask.answerMessageId === input.sourceMessageId &&
    ask.answer === input.decision
  ) {
    return {
      ok: true,
      alreadyResolved: true,
      decision: input.decision,
      message_id: input.messageId,
      approval_effect_id: input.approvalEffectId,
      run_id: targetRun.id,
    };
  }
  return refusal("approval_already_answered", "This approval card was already answered.");
}

export async function resolvePendingApprovalCall(ctx: RunContext, args: Record<string, unknown>) {
  const parsed = ResolvePendingApprovalArgsSchema.safeParse(args);
  if (!parsed.success) {
    return refusal(
      "invalid_approval_resolution",
      "Provide exact message_id, approval_effect_id, and decision (allow or deny).",
    );
  }
  const { message_id: messageId, approval_effect_id: approvalEffectId, decision } = parsed.data;
  const sourceMessageId = ctx.run.sourceMessageId;
  if (
    ctx.run.trigger !== "user" ||
    !ctx.source.ownerStartedRun ||
    ctx.source.messagingChannelRun ||
    !sourceMessageId
  ) {
    return refusal(
      "pending_approval_unavailable",
      "Approvals can only be answered from the owner's direct chat reply.",
    );
  }
  const threadId = ctx.source.conversationThreadId ?? ctx.thread.id;
  const existing = await checkAlreadyResolved(ctx, {
    threadId,
    messageId,
    approvalEffectId,
    decision,
    sourceMessageId,
  });
  if (existing) return existing;

  const selection = await loadThreadPendingApproval(ctx.deps.prisma, {
    threadId,
    spaceId: ctx.run.spaceId,
    actorUserId: ctx.run.userId,
    nowMs: (ctx.deps.now?.() ?? new Date()).getTime(),
  });
  if (selection.kind !== "eligible") {
    return refusal(...REFUSALS[selection.kind]);
  }
  const { approval } = selection;
  if (approval.messageId !== messageId || approval.approvalEffectId !== approvalEffectId) {
    return refusal(
      "approval_card_mismatch",
      "The supplied card IDs do not match the single pending approval card.",
    );
  }

  const answer =
    decision === "allow" && approval.outgoingDraft
      ? JSON.stringify({ outgoingDraft: approval.outgoingDraft.values })
      : decision;
  const answered = await ctx.deps.events.answerRunInput({
    spaceId: ctx.run.spaceId,
    threadId: approval.threadId,
    runId: approval.runId,
    messageId: approval.messageId,
    answeredByUserId: ctx.run.userId,
    approvalEffectId: approval.approvalEffectId,
    answer,
    answerMessageId: sourceMessageId,
  });
  if (!answered) {
    const concurrent = await checkAlreadyResolved(ctx, {
      threadId,
      messageId,
      approvalEffectId,
      decision,
      sourceMessageId,
    });
    if (concurrent) return concurrent;
    return refusal(
      "approval_not_pending",
      "This approval request is no longer awaiting an answer.",
    );
  }
  await wakeRun(ctx.deps.jobs, approval.runId);
  return {
    ok: true,
    decision,
    message_id: approval.messageId,
    approval_effect_id: approval.approvalEffectId,
    run_id: approval.runId,
  };
}
