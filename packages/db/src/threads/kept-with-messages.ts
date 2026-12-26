import { STEP_SCREENSHOT_MIME_TYPES } from "@rakazo/contracts";
import type { Prisma } from "../generated/prisma/client.js";
import { deleteEmailContexts } from "../runs/email-context.js";

/** Deletes what a reply keeps beside its messages. The caller removes the returned screenshots' files. */
export async function deleteKeptWithMessages(
  tx: Prisma.TransactionClient,
  spaceId: string,
  messages: Prisma.MessageWhereInput,
) {
  const clearedRuns = await tx.message.findMany({
    where: { ...messages, runId: { not: null } },
    select: { runId: true },
    distinct: ["runId"],
  });
  const screenshots = await tx.artifact.findMany({
    where: {
      spaceId,
      mimeType: { in: STEP_SCREENSHOT_MIME_TYPES },
      runId: { in: clearedRuns.flatMap((message) => (message.runId ? [message.runId] : [])) },
    },
    select: { id: true, storageKey: true },
  });
  if (screenshots.length > 0)
    await tx.artifact.deleteMany({ where: { id: { in: screenshots.map((row) => row.id) } } });
  await deleteEmailContexts(tx, clearedRuns);
  return screenshots;
}
