import type { PrismaClient } from "@rakazo/db";
import { loadThreadPendingApproval, storedMessageBlocks } from "@rakazo/db";
import { z } from "zod";
import type { RunContext } from "../assembly/run-context.js";
import { refusal } from "../turn/tool-refusal.js";
import { wakeRun } from "../wakeups/wake-run.js";
import {
  PENDING_APPROVAL_INLINE_REFUSALS,
  PENDING_APPROVAL_REFUSALS,
} from "./resolve-pending-approval.prompt.js";

const ResolvePendingApprovalArgsSchema = z.strictObject({
  message_id: z.string().trim().min(1),
  approval_effect_id: z.string().trim().min(1),
  decision: z.enum(["allow", "deny"]),
});

/** Returns the sole eligible pending approval card on an owner's direct user chat turn. */
export async function loadPendingApprovalForTurn(
  deps: { prisma: PrismaClient; now?: () => Date },
  input: {
    run: { trigger: string; spaceId: string; userId: string; sourceMessageId?: string | null };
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
    input.currentTurnRole !== "user" ||
    !input.run.sourceMessageId
  ) {
    return undefined;
  }
  const selection = await loadThreadPendingApproval(deps.prisma, {
    threadId: input.threadId,
    spaceId: input.run.spaceId,
    actorUserId: input.run.userId,
    sourceMessageId: input.run.sourceMessageId,
    nowMs: (deps.now?.() ?? new Date()).getTime(),
  });
  return selection.kind === "eligible" ? selection.approval : undefined;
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
    return refusal(...PENDING_APPROVAL_REFUSALS.unauthorized);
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
  return refusal(...PENDING_APPROVAL_INLINE_REFUSALS.alreadyAnswered);
}

export async function resolvePendingApprovalCall(ctx: RunContext, args: Record<string, unknown>) {
  const parsed = ResolvePendingApprovalArgsSchema.safeParse(args);
  if (!parsed.success) return refusal(...PENDING_APPROVAL_INLINE_REFUSALS.invalidArgs);
  const { message_id: messageId, approval_effect_id: approvalEffectId, decision } = parsed.data;
  const sourceMessageId = ctx.run.sourceMessageId;
  if (
    ctx.run.trigger !== "user" ||
    !ctx.source.ownerStartedRun ||
    ctx.source.messagingChannelRun ||
    !sourceMessageId
  ) {
    return refusal(...PENDING_APPROVAL_INLINE_REFUSALS.unavailable);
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

  const nowMs = (ctx.deps.now?.() ?? new Date()).getTime();
  const selection = await loadThreadPendingApproval(ctx.deps.prisma, {
    threadId,
    spaceId: ctx.run.spaceId,
    actorUserId: ctx.run.userId,
    sourceMessageId,
    nowMs,
  });
  if (selection.kind !== "eligible") return refusal(...PENDING_APPROVAL_REFUSALS[selection.kind]);
  const { approval } = selection;
  if (approval.messageId !== messageId || approval.approvalEffectId !== approvalEffectId) {
    return refusal(...PENDING_APPROVAL_INLINE_REFUSALS.mismatch);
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
    chatApprovalGuard: { sourceMessageId, nowMs },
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
    return refusal(...PENDING_APPROVAL_INLINE_REFUSALS.notPending);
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
