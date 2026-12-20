import type { SkillRecord } from "@rakazo/core";
import { expandSkillReferencesInPrompt, redactSecrets } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { routineRunModelPin } from "../models/model-selection.js";
import { messageToAgentHistoryText } from "../runs/assembly/reply-context.js";
import { routineTimerScheduledFor } from "./routine-coalescing.js";
import { routineContinuityInstruction } from "./routine-continuity.prompt.js";
import { routineTaskInstructions } from "./routine-watch.js";

/** A non-inChat routine that runs again within this window continues from its last clean run. */
export const ROUTINE_CONTINUITY_WINDOW_MS = 15 * 60_000;

const MS_PER_MINUTE = 60_000;
const TERMINAL_RUN_STATUSES = ["completed", "failed", "cancelled"];
const ROUTINE_UPDATE_SCAN_LIMIT = 50;

export function savedRoutineInstructions(
  routineId: string | null,
  clientNonce: string | null | undefined,
  task: {
    prompt: string;
    routinePromptLength?: number | null;
    routinePromptSnapshot?: boolean;
  },
): string {
  if (task.routinePromptLength != null) return task.prompt.slice(0, task.routinePromptLength);
  if (task.routinePromptSnapshot || (routineId && routineTimerScheduledFor(routineId, clientNonce)))
    return task.prompt;
  return routineTaskInstructions(task.prompt);
}

type RoutineModelFields = {
  modelProvider: string | null;
  modelId: string | null;
  thinkingLevel: string | null;
};

function modelPinTuple(pin: ReturnType<typeof routineRunModelPin>) {
  return {
    modelProvider: pin.modelProvider ?? null,
    modelId: pin.modelId ?? null,
    thinkingLevel: pin.thinkingLevel ?? null,
  };
}

function routineModelChanged(
  previous: RoutineModelFields & { modelPinned: boolean },
  routine: RoutineModelFields,
): boolean {
  const prevPin = modelPinTuple(previous.modelPinned ? routineRunModelPin(previous) : {});
  const currPin = modelPinTuple(routineRunModelPin(routine));
  return (
    prevPin.modelProvider !== currPin.modelProvider ||
    prevPin.modelId !== currPin.modelId ||
    prevPin.thinkingLevel !== currPin.thinkingLevel
  );
}

async function routineUpdatedSince(
  prisma: Pick<PrismaClient, "event">,
  spaceId: string,
  routineId: string,
  since: Date,
): Promise<boolean> {
  const updates = await prisma.event.findMany({
    where: {
      spaceId,
      type: "routine.updated",
      createdAt: { gte: since },
    },
    select: { payload: true },
    take: ROUTINE_UPDATE_SCAN_LIMIT,
  });
  if (updates.length >= ROUTINE_UPDATE_SCAN_LIMIT) return true;
  return updates.some(
    (event) =>
      typeof event.payload === "object" &&
      event.payload !== null &&
      "routineId" in event.payload &&
      event.payload.routineId === routineId,
  );
}

type RoutineContinuity = {
  completedAt: Date;
  elapsedMinutes: number;
  summary: string;
};

export type RoutineContinuityInput = {
  run: {
    id: string;
    spaceId: string;
    botId: string;
    userId: string;
    threadId: string;
    routineId: string;
  };
  routine: RoutineModelFields & {
    inChat: boolean;
    prompt: string;
    watch: unknown;
  };
  now: Date;
  historyCompactedUpToSeq?: number | null;
  agentSkills: readonly SkillRecord[];
  runSecrets: readonly string[];
};

async function loadRoutineContinuity(
  prisma: Pick<PrismaClient, "run" | "message" | "event">,
  input: RoutineContinuityInput,
): Promise<RoutineContinuity | undefined> {
  const { run, routine, now, historyCompactedUpToSeq, agentSkills, runSecrets } = input;
  if (routine.inChat) return undefined;

  const previous = await prisma.run.findFirst({
    where: {
      spaceId: run.spaceId,
      routineId: run.routineId,
      botId: run.botId,
      userId: run.userId,
      threadId: run.threadId,
      id: { not: run.id },
      trigger: "routine",
      status: { in: TERMINAL_RUN_STATUSES },
      completedAt: { not: null },
    },
    orderBy: [{ completedAt: "desc" }, { id: "desc" }],
    select: {
      id: true,
      status: true,
      completedAt: true,
      clientNonce: true,
      modelProvider: true,
      modelId: true,
      thinkingLevel: true,
      modelPinned: true,
      task: {
        select: {
          prompt: true,
          routinePromptLength: true,
          routinePromptSnapshot: true,
        },
      },
    },
  });
  if (previous?.status !== "completed" || !previous.completedAt || !previous.task) return undefined;

  const elapsedMs = now.getTime() - previous.completedAt.getTime();
  if (elapsedMs < 0 || elapsedMs > ROUTINE_CONTINUITY_WINDOW_MS) return undefined;

  const previousInstructions = savedRoutineInstructions(
    run.routineId,
    previous.clientNonce,
    previous.task,
  );
  const promptMatches =
    previousInstructions === routine.prompt ||
    (previous.task.routinePromptSnapshot &&
      previousInstructions === expandSkillReferencesInPrompt(routine.prompt, agentSkills));
  if (!promptMatches) return undefined;

  if (routineModelChanged(previous, routine)) return undefined;

  const previousHadWatchNote =
    previous.task.routinePromptLength != null
      ? previous.task.prompt.length > previous.task.routinePromptLength
      : previousInstructions.length < previous.task.prompt.length;
  if (previousHadWatchNote && routine.watch == null) return undefined;

  if (await routineUpdatedSince(prisma, run.spaceId, run.routineId, previous.completedAt))
    return undefined;

  const message = await prisma.message.findFirst({
    where: {
      runId: previous.id,
      threadId: run.threadId,
      role: "bot",
      ...(historyCompactedUpToSeq == null ? {} : { seq: { gt: historyCompactedUpToSeq } }),
    },
    orderBy: { seq: "desc" },
    select: { id: true, threadId: true, role: true, blocks: true },
  });
  if (!message) return undefined;

  const rawSummary = messageToAgentHistoryText(message).trim();
  if (!rawSummary) return undefined;

  return {
    completedAt: previous.completedAt,
    elapsedMinutes: Math.floor(elapsedMs / MS_PER_MINUTE),
    summary: redactSecrets(rawSummary, runSecrets),
  };
}

export async function loadRoutineContinuityPrompt(
  prisma: Pick<PrismaClient, "run" | "message" | "event">,
  input: RoutineContinuityInput,
): Promise<string | undefined> {
  const continuity = await loadRoutineContinuity(prisma, input);
  return continuity ? routineContinuityInstruction(continuity) : undefined;
}
