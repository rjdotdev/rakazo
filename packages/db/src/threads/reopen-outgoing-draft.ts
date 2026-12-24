import type { Prisma } from "../database/client.js";
import { appendEventInTransaction } from "./events.js";
import { changeMessageBlocks } from "./message-blocks.js";

/**
 * Puts an approved draft back to waiting inside the pause that posts its new card, so a crash
 * leaves either the approved draft or the new card, never neither. The old card closes as expired.
 */
export async function reopenOutgoingDraft(
  tx: Prisma.TransactionClient,
  input: {
    spaceId: string;
    threadId: string;
    botId: string;
    runId: string;
    effectId: string;
    messageId: string;
  },
): Promise<void> {
  const { spaceId, threadId, botId, runId, effectId, messageId } = input;
  const reopened = await tx.externalEffect.updateMany({
    where: { id: effectId, spaceId, runId, status: "approved" },
    data: { status: "intended" },
  });
  if (reopened.count !== 1) throw new Error("This draft is no longer approved.");
  const message = await tx.message.findFirst({
    where: { id: messageId, threadId, runId, role: "bot" },
    select: { id: true, blocks: true },
  });
  const closed =
    message &&
    changeMessageBlocks(message, (block) =>
      block.kind === "ask" && block.approvalEffectId === effectId
        ? { ...block, expired: true as const }
        : block,
    );
  if (!closed) return;
  await tx.message.update({ where: { id: messageId }, data: { blocks: closed.stored } });
  await appendEventInTransaction(tx, {
    spaceId,
    threadId,
    botId,
    type: "thread.message.updated",
    runId,
    payload: { messageId, role: "bot", blocks: closed.blocks },
  });
}
