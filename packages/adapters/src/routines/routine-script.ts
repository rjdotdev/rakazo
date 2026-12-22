import { createHash } from "node:crypto";
import type { AgentRunRequest } from "@rakazo/adapter-kit";
import type { RoutineHistory } from "@rakazo/contracts";
import { ACTIVE_RUN_STATUSES, containsSecret, looksLikeCredential } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { runCodeModeActivity, SCRIPT_RETENTION_MS } from "@rakazo/db";
import { z } from "zod";
import type { RunContext } from "../runs/assembly/run-context.js";
import { codeModeRuntime } from "../runtime/pi/tools/code-mode/code-mode.js";
import { routineTimerNonce, routineTimerScheduledFor } from "./routine-coalescing.js";

const savedScript = z.strictObject({
  key: z.string(),
  code: z.string().min(1).max(16000),
});

function parseSavedScript(raw: string) {
  try {
    return savedScript.safeParse(JSON.parse(raw)).data;
  } catch {
    // An unreadable entry is a cache miss.
    return undefined;
  }
}

/** The script of the routine's latest scheduled run, for its owner to read. */
export async function readRoutineScript(
  prisma: PrismaClient,
  { spaceId, userId }: { spaceId: string; userId: string },
  { id: routineId, botId }: { id: string; botId: string },
): Promise<RoutineHistory["script"]> {
  if (!codeModeRuntime(botId)) return;
  const run = await prisma.run.findFirst({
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
    select: {
      id: true,
      status: true,
      createdAt: true,
      startedAt: true,
      task: { select: { createdAt: true, routineScript: true, codeModeActivity: true } },
    },
  });
  if (run?.status !== "completed" || !run.task.routineScript) return;
  const saved = parseSavedScript(run.task.routineScript);
  if (!saved) return;
  const activity =
    run.task.createdAt.getTime() >= Date.now() - SCRIPT_RETENTION_MS
      ? runCodeModeActivity(run.task.codeModeActivity, run.id)
      : [];
  const replay = activity.find((entry) => entry.replay);
  return {
    code: looksLikeCredential(saved.code) ? null : saved.code,
    replay: replay && {
      at: (run.startedAt ?? run.createdAt).toISOString(),
      quiet: replay.outcome === "quiet",
    },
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
        ctx.state.routineScript = JSON.stringify({ key, code: source });
    },
  };
}
