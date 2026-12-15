import type { Prisma, PrismaClient } from "../database/client.js";
import { contentEncryptionOf } from "../encryption/content-encryption.js";

/**
 * Gives threads a new owner. A thread's summary is sealed to its owner, so each one is sealed
 * again for the new owner, and a compaction that read the thread before the move is refused.
 */
export async function handOverThreads(
  prisma: PrismaClient,
  tx: Prisma.TransactionClient,
  where: Prisma.ThreadWhereInput,
  toUserId: string,
): Promise<void> {
  const summarized = (
    await tx.thread.findMany({
      where,
      select: { id: true, spaceId: true, historyCompactionSummary: true },
    })
  ).filter((thread) => thread.historyCompactionSummary !== null);
  await tx.thread.updateMany({
    where,
    data: { userId: toUserId, historyCompactionGeneration: { increment: 1 } },
  });
  const encryption = contentEncryptionOf(prisma);
  for (const thread of summarized) {
    const row = { ...thread, userId: toUserId };
    const { historyCompactionSummary } = (await encryption?.sealRow("Thread", row)) ?? row;
    await tx.$executeRaw`UPDATE "threads" SET "historyCompactionSummary" = ${historyCompactionSummary} WHERE "id" = ${thread.id}`;
  }
}
