import { humanizeToolName } from "@rakazo/core";
import type { AuditEventInput, AuditEventTx } from "../account/audit-events.js";
import { recordAuditEventInTransaction } from "../account/audit-events.js";
import type { PrismaClient } from "../database/client.js";
import { runAsSystemInTransaction } from "../database/row-security.js";

const WAIT_ENDS = {
  approved: { action: "guardrail.pause", resolution: "resumed", outcome: "success" },
  denied: { action: "guardrail.pause", resolution: "denied", outcome: "denied" },
  expired: { action: "guardrail.pause", resolution: "abandoned", outcome: "denied" },
  interrupted: { action: "guardrail.interrupted", resolution: "abandoned", outcome: "denied" },
} as const;

export type ApprovalWaitEnd = keyof typeof WAIT_ENDS;

type ApprovalAuditTx = AuditEventTx & Pick<PrismaClient, "externalEffect">;
type ApprovalEvent = Pick<AuditEventInput, "action" | "outcome" | "metadata">;

export function recordApprovalAskedInTransaction(
  tx: ApprovalAuditTx,
  effectId: string,
): Promise<void> {
  return recordApprovalEvents(tx, [
    [effectId, { action: "guardrail.tool_escalation", outcome: "success" }],
  ]);
}

export function recordApprovalWaitsEndedInTransaction(
  tx: ApprovalAuditTx,
  askedAtByEffectId: ReadonlyMap<string, Date>,
  end: ApprovalWaitEnd,
  endedAt = new Date(),
): Promise<void> {
  const { action, resolution, outcome } = WAIT_ENDS[end];
  return recordApprovalEvents(
    tx,
    [...askedAtByEffectId].map(([effectId, askedAt]) => [
      effectId,
      {
        action,
        outcome,
        metadata: { resolution, durationMs: Math.max(0, endedAt.getTime() - askedAt.getTime()) },
      },
    ]),
  );
}

/** Every row about one card carries its effect's id, as `tool.call` and `approval.decided` do. */
function recordApprovalEvents(
  tx: ApprovalAuditTx,
  events: readonly (readonly [effectId: string, event: ApprovalEvent])[],
): Promise<void> {
  return runAsSystemInTransaction(tx, "audit approval cards", async () => {
    const effects = await tx.externalEffect.findMany({
      where: { id: { in: events.map(([effectId]) => effectId) } },
      select: {
        id: true,
        kind: true,
        spaceId: true,
        runId: true,
        run: { select: { threadId: true, bot: { select: { id: true, name: true } } } },
      },
    });
    const effectById = new Map(effects.map((effect) => [effect.id, effect]));
    await recordAuditEventInTransaction(
      tx,
      ...events.map(([effectId, event]): AuditEventInput => {
        const effect = effectById.get(effectId);
        if (!effect) throw new Error(`Approval effect ${effectId} not found`);
        return {
          ...event,
          actor: { type: "bot", id: effect.run.bot.id, label: effect.run.bot.name },
          spaceId: effect.spaceId,
          target: { type: "tool", id: effect.kind, label: humanizeToolName(effect.kind) },
          runId: effect.runId,
          threadId: effect.run.threadId,
          metadata: { effectId, ...event.metadata },
        };
      }),
    );
  });
}
