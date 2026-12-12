import { humanizeToolName } from "@rakazo/core";
import type { AuditEventInput, AuditEventTx } from "../account/audit-events.js";
import { recordAuditEventInTransaction } from "../account/audit-events.js";
import type { PrismaClient } from "../database/client.js";

/** How an approval card's wait ended, as the guardrail audit records it. */
const WAIT_ENDS = {
  approved: { action: "guardrail.pause", resolution: "resumed", outcome: "success" },
  denied: { action: "guardrail.pause", resolution: "denied", outcome: "denied" },
  expired: { action: "guardrail.pause", resolution: "abandoned", outcome: "denied" },
  interrupted: { action: "guardrail.interrupted", resolution: "abandoned", outcome: "denied" },
} as const;

export type ApprovalWaitEnd = keyof typeof WAIT_ENDS;

type ApprovalAuditTx = AuditEventTx & Pick<PrismaClient, "externalEffect">;

/**
 * The run now waits on a person to approve this effect. Each row of one card carries the effect's
 * id, as `tool.call`, `approval.auto_reviewed` and `approval.decided` do.
 */
export function recordApprovalAskedInTransaction(
  tx: ApprovalAuditTx,
  effectId: string,
): Promise<void> {
  return recordApprovalEvent(tx, effectId, {
    action: "guardrail.tool_escalation",
    outcome: "success",
  });
}

/** The card's wait ended. Written with the change that ended it, so a replay adds no row. */
export function recordApprovalWaitEndInTransaction(
  tx: ApprovalAuditTx,
  effectId: string,
  end: ApprovalWaitEnd,
  askedAt: Date,
  endedAt = new Date(),
): Promise<void> {
  const { action, resolution, outcome } = WAIT_ENDS[end];
  return recordApprovalEvent(tx, effectId, {
    action,
    outcome,
    metadata: { resolution, durationMs: Math.max(0, endedAt.getTime() - askedAt.getTime()) },
  });
}

async function recordApprovalEvent(
  tx: ApprovalAuditTx,
  effectId: string,
  event: Pick<AuditEventInput, "action" | "outcome" | "metadata">,
): Promise<void> {
  const effect = await tx.externalEffect.findUniqueOrThrow({
    where: { id: effectId },
    select: {
      kind: true,
      spaceId: true,
      runId: true,
      run: { select: { threadId: true, bot: { select: { id: true, name: true } } } },
    },
  });
  await recordAuditEventInTransaction(tx, {
    ...event,
    actor: { type: "bot", id: effect.run.bot.id, label: effect.run.bot.name },
    spaceId: effect.spaceId,
    target: { type: "tool", id: effect.kind, label: humanizeToolName(effect.kind) },
    runId: effect.runId,
    threadId: effect.run.threadId,
    metadata: { effectId, ...event.metadata },
  });
}
