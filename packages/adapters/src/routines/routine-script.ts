import { createHash } from "node:crypto";
import type { AgentRunRequest } from "@rakazo/adapter-kit";
import type { RoutineHistory } from "@rakazo/contracts";
import { ACTIVE_RUN_STATUSES, containsSecret, looksLikeCredential } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { MEDIA_OPERATION_KINDS } from "@rakazo/db";
import { z } from "zod";
import type { RunContext } from "../runs/assembly/run-context.js";
import { codeModeRuntime } from "../runtime/pi/tools/code-mode/code-mode.js";
import { routineTimerNonce, routineTimerScheduledFor } from "./routine-coalescing.js";

const savedScript = z.strictObject({
  key: z.string(),
  code: z.string().min(1).max(16000),
  // Absent on scripts saved before replays were marked.
  replayed: z.boolean().optional(),
});

function parseSavedScript(raw: string) {
  try {
    return savedScript.safeParse(JSON.parse(raw)).data;
  } catch {
    // An unreadable entry is a cache miss.
    return undefined;
  }
}

const COMPARED_RUNS = 100;

/** The script of the routine's latest scheduled run, and what replaying it saved, for its owner. */
export async function readRoutineScript(
  prisma: PrismaClient,
  { spaceId, userId }: { spaceId: string; userId: string },
  { id: routineId, botId }: { id: string; botId: string },
): Promise<RoutineHistory["script"]> {
  if (!codeModeRuntime(botId)) return;
  const runs = await prisma.run.findMany({
    where: {
      routineId,
      botId,
      spaceId,
      userId,
      thread: { userId, groupId: null },
      trigger: "routine",
      clientNonce: { startsWith: routineTimerNonce(routineId, "") },
      // A run in progress has not replaced the script yet.
      status: { notIn: [...ACTIVE_RUN_STATUSES] },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: COMPARED_RUNS,
    select: {
      id: true,
      status: true,
      createdAt: true,
      startedAt: true,
      task: { select: { routineScript: true } },
    },
  });
  const scripts = runs.map(({ status, task }) =>
    status === "completed" && task.routineScript ? parseSavedScript(task.routineScript) : undefined,
  );
  const [latest] = scripts;
  const [latestRun] = runs;
  if (!latest || !latestRun) return;
  // Compare one script setup only. Runs saved before the marker existed are left out.
  const compared = runs.flatMap((run, i) => {
    const { key, replayed } = scripts[i] ?? {};
    return key === latest.key && replayed !== undefined ? [{ ...run, replayed }] : [];
  });
  const usage = compared.length
    ? await prisma.usageRecord.groupBy({
        by: ["parentRunId"],
        where: {
          spaceId,
          userId,
          createdAt: { gte: compared.at(-1)!.createdAt },
          parentRunId: { in: compared.map((run) => run.id) },
          operationKind: { notIn: MEDIA_OPERATION_KINDS },
        },
        _sum: { totalTokens: true },
        _count: { _all: true, totalTokens: true },
      })
    : [];
  // Null marks a run with any unmeasured call.
  const totals = new Map(
    usage.map((row) => [
      row.parentRunId,
      row._count.totalTokens === row._count._all ? row._sum.totalTokens : null,
    ]),
  );
  const average = (replayed: boolean) => {
    const measured = compared.flatMap((run) => {
      if (run.replayed !== replayed) return [];
      // A replay can finish without any model call. A run that wrote the script cannot.
      const total = totals.has(run.id) ? totals.get(run.id) : replayed ? 0 : null;
      return total == null ? [] : [total];
    });
    if (!measured.length) return;
    return Math.round(measured.reduce((sum, total) => sum + total, 0) / measured.length);
  };
  const writing = average(false);
  const replaying = average(true);
  return {
    code: looksLikeCredential(latest.code) ? null : latest.code,
    replay: latest.replayed
      ? {
          at: (latestRun.startedAt ?? latestRun.createdAt).toISOString(),
          quiet: !totals.has(latestRun.id),
        }
      : undefined,
    tokens:
      writing && replaying !== undefined
        ? { writing, replaying, percent: Math.round((replaying / writing - 1) * 100) }
        : undefined,
  };
}

export async function prepareRoutineScript(
  ctx: RunContext,
  request: AgentRunRequest,
  basePrompt: string,
): Promise<AgentRunRequest["routineScript"]> {
  const { run, fence } = ctx;
  const { routineId, userId, spaceId, threadId, botId } = run;
  if (
    run.trigger !== "routine" ||
    !routineId ||
    !routineTimerScheduledFor(routineId, run.clientNonce) ||
    fence !== 1 ||
    request.turnCheckpoint ||
    request.resumeFromCheckpoint ||
    ctx.source.messagingChannelRun ||
    !codeModeRuntime(botId)
  )
    return;

  const scope = { routineId, userId, spaceId, threadId, botId };
  const key = createHash("sha256")
    .update(
      JSON.stringify([
        1,
        scope,
        // Clearing history keeps the thread ID but retires scripts from that conversation.
        ctx.thread.historyCompactionGeneration,
        basePrompt,
        ctx.bot.instructions,
        request.model.provider,
        request.model.id,
        request.model.connectionId,
        request.tools,
      ]),
    )
    .digest("hex");
  // Never reach past a failed tick or one that stopped producing a reusable script.
  const previous = await ctx.deps.prisma.run.findFirst({
    where: {
      ...scope,
      trigger: "routine",
      clientNonce: { startsWith: routineTimerNonce(routineId, "") },
      createdAt: { lt: run.createdAt },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { status: true, task: { select: { routineScript: true } } },
  });
  const raw = previous?.status === "completed" && previous.task.routineScript;
  let code: string | undefined;
  if (raw) {
    const saved = parseSavedScript(raw);
    if (saved?.key === key && !containsSecret(saved.code, ctx.secrets)) code = saved.code;
  }
  return {
    code,
    save(source) {
      if (!containsSecret(source, ctx.secrets))
        ctx.state.routineScript = JSON.stringify({ key, code: source, replayed: source === code });
    },
  };
}
