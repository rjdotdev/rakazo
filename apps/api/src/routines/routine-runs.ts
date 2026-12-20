import { ORPCError } from "@orpc/server";
import type { Actor, RoutineHistory, RoutineRun, RoutineRunCursor } from "@rakazo/contracts";
import { ROUTINE_HISTORY_PAGE_SIZE } from "@rakazo/contracts";
import { runFailureError, TERMINAL_RUN_STATUSES } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  memberVisibleWhere,
  Prisma,
  routineActorVisibleWhere,
  safeIsSpaceOwner,
  visibleBotWhere,
} from "@rakazo/db";

export async function listRoutineRuns(
  prisma: PrismaClient,
  actor: Actor,
  routineId: string,
  before?: RoutineRunCursor,
  limit = ROUTINE_HISTORY_PAGE_SIZE,
): Promise<RoutineHistory> {
  const spaceOwner = await safeIsSpaceOwner(prisma, actor);
  const routine = await prisma.routine.findFirst({
    where: {
      id: routineId,
      spaceId: actor.spaceId,
      bot: { archivedAt: null, AND: [visibleBotWhere(actor.userId, spaceOwner)] },
      AND: [routineActorVisibleWhere(actor.userId)],
    },
    select: { botId: true },
  });
  if (!routine) throw new ORPCError("NOT_FOUND");

  const rows = await prisma.run.findMany({
    where: {
      routineId,
      botId: routine.botId,
      spaceId: actor.spaceId,
      // A routine kept across a switch back to shared ran in its owner's private chat meanwhile.
      thread: memberVisibleWhere(actor.userId),
      ...(before
        ? {
            OR: [
              { createdAt: { lt: new Date(before.createdAt) } },
              { createdAt: new Date(before.createdAt), id: { lt: before.id } },
            ],
          }
        : {}),
    },
    select: {
      id: true,
      botId: true,
      threadId: true,
      thread: { select: { groupId: true } },
      status: true,
      error: true,
      lateSince: true,
      createdAt: true,
      startedAt: true,
      completedAt: true,
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
  });
  const runs = rows.slice(0, limit);
  const last = runs.at(-1);
  const nextCursor =
    rows.length > limit && last ? { id: last.id, createdAt: last.createdAt.toISOString() } : null;
  // Routine runs can finish silently. A chat link opens the first message a run posted.
  const messages = runs.length
    ? await prisma.$queryRaw<Array<{ id: string; runId: string; threadId: string }>>(Prisma.sql`
        SELECT DISTINCT ON (m."runId") m.id, m."runId", m."threadId"
        FROM messages m
        INNER JOIN runs r ON r.id = m."runId" AND r."threadId" = m."threadId"
        INNER JOIN threads t ON t.id = m."threadId"
        WHERE r.id IN (${Prisma.join(runs.map((run) => run.id))})
          AND r."spaceId" = ${actor.spaceId}
          AND t."spaceId" = ${actor.spaceId}
          AND m.role = 'bot'
        ORDER BY m."runId", m.seq
      `)
    : [];
  const replyByRun = new Map(messages.map((message) => [message.runId, message.id]));
  return {
    nextCursor,
    runs: runs.map((run) => ({
      id: run.id,
      botId: run.botId,
      groupId: run.thread.groupId,
      status: run.status as RoutineRun["status"],
      error: runFailureError({ type: `run.${run.status}`, payload: { error: run.error } }),
      createdAt: run.createdAt.toISOString(),
      startedAt: run.startedAt?.toISOString() ?? null,
      lateSince: run.lateSince?.toISOString() ?? null,
      completedAt: run.completedAt?.toISOString() ?? null,
      messageId: replyByRun.get(run.id) ?? null,
    })),
  };
}

/**
 * Routine ids whose latest visible terminal run failed, fetched in one query.
 * Active runs are ignored so a running retry keeps showing the previous failure until it finishes.
 */
export async function failedLatestRoutineRuns(
  prisma: Pick<PrismaClient, "$queryRaw">,
  actor: Pick<Actor, "spaceId" | "userId">,
  routineIds: readonly string[],
): Promise<Set<string>> {
  if (routineIds.length === 0 || typeof prisma.$queryRaw !== "function") return new Set();
  const rows = await prisma.$queryRaw<Array<{ routineId: string; status: string }>>(Prisma.sql`
    SELECT DISTINCT ON (r."routineId") r."routineId", r.status
    FROM runs r
    INNER JOIN threads t ON t.id = r."threadId"
    WHERE r."spaceId" = ${actor.spaceId}
      AND r."routineId" IN (${Prisma.join(routineIds)})
      AND r.status IN (${Prisma.join(TERMINAL_RUN_STATUSES)})
      AND t."spaceId" = ${actor.spaceId}
      AND (t."memberUserId" IS NULL OR t."memberUserId" = ${actor.userId})
    ORDER BY r."routineId", r."createdAt" DESC, r.id DESC
  `);
  return new Set(rows.filter((row) => row.status === "failed").map((row) => row.routineId));
}
