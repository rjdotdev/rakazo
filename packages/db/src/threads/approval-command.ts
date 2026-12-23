import type { Actor } from "@rakazo/contracts";
import { recordSecurityEvent } from "../account/security-events.js";
import { readMessageBlocks } from "./message-blocks.js";

export function commandCanAnswerApproval(
  run: { trigger: string },
  message: Parameters<typeof readMessageBlocks>[0],
  effect: { kind: string; batchActions: unknown },
  input: { answer: string },
): boolean {
  // Only attended, ordinary web reads. Other effects retain the card's full controls.
  if (run.trigger !== "user" || effect.kind !== "web_fetch" || effect.batchActions !== null)
    return false;
  if (input.answer !== "allow" && input.answer !== "deny") return false;
  const { blocks, intact } = readMessageBlocks(message);
  const pending = blocks.filter((block) => block.kind === "ask" && block.status !== "answered");
  const ask = pending[0];
  return (
    intact &&
    pending.length === 1 &&
    ask?.kind === "ask" &&
    !ask.outgoingDraft &&
    !ask.instructionUpdate
  );
}

export async function recordRunApprovalDecision(
  input: Pick<Actor, "spaceId"> & { answeredByUserId: string; runId: string },
  approval?: { decision: string; effectKind: string; effectId: string },
) {
  if (!approval) return;
  await recordSecurityEvent({
    type: "approval.decided",
    userId: input.answeredByUserId,
    spaceId: input.spaceId,
    metadata: { ...approval, runId: input.runId },
  });
}
