import { humanizeToolName } from "@rakazo/core";
import type { AuditEventInput } from "@rakazo/db";
import { recordAuditEvent } from "@rakazo/db";
import type { RunContext } from "../assembly/run-context.js";

/** A bot's consequential tool call, recorded in its organization's audit log. */
export async function auditToolCall(
  ctx: RunContext,
  tool: string,
  outcome: "success" | "failure" | "denied",
  metadata: AuditEventInput["metadata"],
  {
    action = "tool.call",
    actor = { type: "bot", id: ctx.bot.id, label: ctx.bot.name },
  }: Partial<Pick<AuditEventInput, "action" | "actor">> = {},
): Promise<void> {
  await recordAuditEvent({
    action,
    actor,
    spaceId: ctx.run.spaceId,
    target: { type: "tool", id: tool, label: humanizeToolName(tool) },
    outcome,
    runId: ctx.runId,
    threadId: ctx.thread.id,
    metadata,
  });
}
